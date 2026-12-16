const test = require('node:test');
const assert = require('node:assert/strict');
const dgram = require('dgram');
const http = require('http');
const { UpnpClient, findControlUrl, isLanAddress } = require('../server/upnp-client');
const UPnPManager = require('../server/upnp');

const description = (controlUrl) => `<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0"><device>
  <deviceType>urn:schemas-upnp-org:device:InternetGatewayDevice:1</deviceType>
  <deviceList><device><deviceList><device><serviceList>
    <service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType>
      <controlURL>${controlUrl}</controlURL></service>
  </serviceList></device></deviceList></device></deviceList>
</device></root>`;

/**
 * ルーターの偽物。SSDP の呼びかけに答え、機器説明と操作（SOAP）を受け付ける
 * @param {object} [options]
 * @param {(httpPort: number) => string} [options.location] 返事に書く機器説明の場所
 * @param {string} [options.controlUrl] 機器説明に書く操作の宛先
 * @param {(action: string, body: string) => {status: number, body: string}} [options.handle]
 */
async function fakeRouter({ location, controlUrl = '/ctl', handle, bigDescription = false } = {}) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      if (req.url === '/desc.xml') {
        res.writeHead(200, { 'Content-Type': 'text/xml' });
        res.end(bigDescription ? 'x'.repeat(300 * 1024) : description(controlUrl));
        return;
      }
      const action = /#(\w+)"/.exec(req.headers.soapaction || '')?.[1];
      calls.push({ action, body });
      const reply = handle ? handle(action, body) : null;
      if (reply) {
        res.writeHead(reply.status, { 'Content-Type': 'text/xml' });
        res.end(reply.body);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end(action === 'GetExternalIPAddress'
        ? '<s:Envelope><s:Body><u:GetExternalIPAddressResponse><NewExternalIPAddress>203.0.113.7</NewExternalIPAddress></u:GetExternalIPAddressResponse></s:Body></s:Envelope>'
        : `<s:Envelope><s:Body><u:${action}Response/></s:Body></s:Envelope>`);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const httpPort = server.address().port;
  const ssdp = dgram.createSocket('udp4');
  ssdp.on('message', (msg, rinfo) => {
    const where = location ? location(httpPort) : `http://127.0.0.1:${httpPort}/desc.xml`;
    ssdp.send(Buffer.from(`HTTP/1.1 200 OK\r\nST: upnp:rootdevice\r\nLOCATION: ${where}\r\n\r\n`), rinfo.port, rinfo.address);
  });
  await new Promise((resolve) => ssdp.bind(0, '127.0.0.1', resolve));
  const client = new UpnpClient({
    timeout: 2000,
    ssdp: { address: '127.0.0.1', port: ssdp.address().port },
    isAllowedDevice: (address) => address === '127.0.0.1',
    sourceAddresses: ['127.0.0.1']
  });
  return {
    client,
    calls,
    httpPort,
    close: () => new Promise((resolve) => { ssdp.close(); server.close(resolve); })
  };
}

test('opens, reads the external IP, and closes a port through the router', async () => {
  const router = await fakeRouter();
  try {
    assert.equal(await router.client.externalIp(), '203.0.113.7');
    await router.client.portMapping({ public: 7244, private: 7244, ttl: 0, description: 'Otsumami<&>Cast' });
    await router.client.portUnmapping({ public: 7244 });
    assert.deepEqual(router.calls.map((c) => c.action), ['GetExternalIPAddress', 'AddPortMapping', 'DeletePortMapping']);
    const add = router.calls[1].body;
    for (const part of ['<NewExternalPort>7244</NewExternalPort>', '<NewProtocol>TCP</NewProtocol>', '<NewInternalClient>127.0.0.1</NewInternalClient>',
      '<NewPortMappingDescription>Otsumami&lt;&amp;&gt;Cast</NewPortMappingDescription>', '<NewLeaseDuration>0</NewLeaseDuration>']) {
      assert.ok(add.includes(part), part);
    }
  } finally {
    await router.close();
  }
});

test('router errors carry the UPnP error code', async () => {
  const router = await fakeRouter({
    handle: (action) => (action === 'DeletePortMapping'
      ? { status: 500, body: '<s:Envelope><s:Body><s:Fault><detail><UPnPError><errorCode>714</errorCode><errorDescription>NoSuchEntryInArray</errorDescription></UPnPError></detail></s:Fault></s:Body></s:Envelope>' }
      : null)
  });
  try {
    await assert.rejects(router.client.portUnmapping({ public: 7244 }), (error) => error.upnpCode === 714 && /NoSuchEntryInArray/.test(error.message));
  } finally {
    await router.close();
  }
});

test('a reply that points to another machine is ignored', async () => {
  const elsewhere = await fakeRouter({ location: (port) => `http://127.0.0.2:${port}/desc.xml` });
  try {
    await assert.rejects(elsewhere.client.externalIp(), /No UPnP gateway/);
  } finally {
    await elsewhere.close();
  }
  const control = await fakeRouter({ controlUrl: 'http://10.0.0.5/ctl' });
  try {
    await assert.rejects(control.client.externalIp(), /別の機器/);
  } finally {
    await control.close();
  }
  const big = await fakeRouter({ bigDescription: true });
  try {
    await assert.rejects(big.client.externalIp(), /大きすぎ/);
  } finally {
    await big.close();
  }
});

test('UPnPManager opens and closes the port with the new client', async () => {
  const router = await fakeRouter();
  try {
    const manager = new UPnPManager({ publicPort: 7244, privatePort: 7244, client: router.client });
    const opened = await manager.openPort(7244);
    assert.equal(opened.success, true, opened.error);
    assert.equal(await manager.getExternalIP(), '203.0.113.7');
    const closed = await manager.closePort(7244);
    assert.equal(closed.success, true, closed.error);
    assert.deepEqual((await manager.openPort(8000)).success, false, 'only the configured port');
  } finally {
    await router.close();
  }
});

test('only LAN addresses count as routers, and services are picked by type', () => {
  for (const ok of ['192.168.1.1', '10.0.0.1', '172.16.0.1', '172.31.255.254', '169.254.1.1']) assert.ok(isLanAddress(ok), ok);
  for (const ng of ['8.8.8.8', '172.32.0.1', '127.0.0.1', 'evil.example', '']) assert.ok(!isLanAddress(ng), ng);
  const found = findControlUrl(description('/upnp/control/WANIPConn1'), 'http://192.168.1.1:5000/desc.xml');
  assert.deepEqual(found, { serviceType: 'urn:schemas-upnp-org:service:WANIPConnection:1', controlUrl: 'http://192.168.1.1:5000/upnp/control/WANIPConn1' });
});

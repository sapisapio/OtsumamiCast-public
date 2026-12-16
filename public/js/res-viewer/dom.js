// レス欄の画面で使う小さな部品。

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function iconButton(act, icon, title, label) {
  const button = el('button', 'rv-btn');
  button.type = 'button';
  button.dataset.act = act;
  button.title = title;
  const i = el('i', `fa-solid ${icon}`);
  button.appendChild(i);
  if (label) button.append(` ${label}`);
  return button;
}


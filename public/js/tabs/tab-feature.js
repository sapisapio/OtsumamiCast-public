import { updateTabStates } from './profile-tab-ui.js';

const featuresByTab = {
  profile: ['プロフ', true, '配信者情報やリンクを記載できます。フリーフォームはプレイ中のゲームや所持ハード等にご活用下さい。'],
  otsumami: ['動画', true, 'URLリクエストされたYouTube動画を表示部で再生します。リスナーとの視聴同期は廃止しました。'],
  stamps: ['スタンプ', true, 'stampsフォルダの一括登録と、旧スタンプキャストのバックアップの取り込みの対応をしました（ホスト設定 → 一括操作）。'],
  drawing: ['お絵かき', null, '全体お絵かきは共有キャンバスで、表示部の背景に使えます。お絵かきスタンプは個別に描いて送れるスタンプです。どちらもホストが後から保存できます。'],
  ohinerimaki: ['おひねり撒き', false, '配信者への支援用URLを設定できます。送金機能はありません。改造版で生じた情報の書き換え等のトラブルについては一切責任を負いません。'],
  vcast: ['VCAST', false, '表示部に画像を出して動かせる「なんちゃってアバター」です。複数枚の画像で瞬きや口パクもできます。'],
  topics: ['話題', false, 'トークテーマをランダムに引けます。リスナーからのお題も受け付けられます。'],
  matching: ['募集', true, '定員を指定して、参加希望者の人数をリアルタイムで確認できます。麻雀やマルチのメンバー募集に。定員に達すると通知します。'],
  poll: ['投票', true, '質問と選択肢をリスナーに表示し、1回線1票で受け付けます。配信を跨いでも締め切るまで受付が続きます。'],
  drum: ['抽選', true, '最大10件の候補をカードにして、裏向きで混ぜて1枚選べます。罰ゲームや、迷ったときの決め方等に。'],
};

export function initTabFeature(key, container) {
  const api = window.electronAPI;
  if (!api?.setTabFeature || !Object.hasOwn(featuresByTab, key)) return;
  const [name, defaultEnabled, description] = featuresByTab[key];
  const header = Object.assign(document.createElement('div'), { className:'tab-feature-intro' });
  const note = Object.assign(document.createElement('p'), { className:'tab-feature-description', textContent:description });
  header.append(note);
  container.prepend(header);

  // お絵かきの共有キャンバスとスタンプは独立した受付。
  const drawingControls = container.querySelector('[data-drawing-acceptance]');
  if (key === 'drawing' && drawingControls) {
    header.prepend(drawingControls);
    return;
  }

  const input = Object.assign(document.createElement('input'), { type:'checkbox', disabled:true });
  input.setAttribute('role', 'switch');
  input.setAttribute('aria-label', name);
  const track = document.createElement('i');
  track.setAttribute('aria-hidden', 'true');
  const state = Object.assign(document.createElement('span'), { className:'tab-feature-state' });
  state.setAttribute('aria-hidden', 'true');
  const label = Object.assign(document.createElement('label'), { className:'feature-switch' });
  label.append(input, track, state);
  header.prepend(label);
  const body = container.querySelector('[data-tab-feature-body]');
  let saved = defaultEnabled;
  const render = () => {
    input.checked = saved;
    state.textContent = saved ? '有効' : '無効';
    if (body) body.hidden = !saved;
  };
  render();
  const apply = (features) => {
    saved = features?.[key] ?? defaultEnabled;
    render();
  };
  const refresh = ({ detail }) => apply(detail?.features);
  window.addEventListener('otsumamiFeaturesChanged', refresh);
  window.addEventListener('pagehide', () => window.removeEventListener('otsumamiFeaturesChanged', refresh), { once:true });
  fetch('/api/profile-config').then(response => response.json()).then(data => {
    if (!data.success) throw Error('機能の設定を読み込めませんでした');
    apply(data.config.features);
    input.disabled = false;
  }).catch(error => {
    label.title = error.message;
    window.showToast?.(error.message, 'error');
  });

  input.addEventListener('change', async () => {
    input.disabled = true;
    try {
      const features = await api.setTabFeature(key, input.checked);
      updateTabStates(features);
      window.dispatchEvent(new CustomEvent('otsumamiFeaturesChanged', { detail:{ features } }));
    } catch {
      render();
      window.showToast?.('機能の設定を保存できませんでした', 'error');
    } finally {
      input.disabled = false;
    }
  });
}

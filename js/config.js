// 智子：全域設定
// 這裡集中放所有「之後可能要調整」的數值，其他檔案只讀不改。

export const APP = {
  name: '智子',
  version: '0.1.0', // Phase 1
};

// VDO.Ninja 連線設定
// salt 一定要明確設成 'vdo.ninja'：智子放在自己的網域時，SDK 預設會用網域當 salt，
// 那樣 VDO.Ninja 官方的觀看連結（備援用）就對不上智子的串流。
export const SIGNAL = {
  salt: 'vdo.ninja',
};

// 角色代號
export const ROLE = {
  A: 'a',        // 戶外演員（手機）
  B: 'b',        // 房間演員（Mac）
  DIRECTOR: 'd', // 導演
  CREW: 'c',     // 組員
};

// 演員畫面的預設擷取規格（Phase 2 會改成由導演推送）
export const CAPTURE = {
  width: 1280,
  height: 720,
  frameRate: 24,
  // 演員互相通話與給監看用的上傳位元率（kbps）
  maxBitrate: 2500,
};

// 演員每隔幾毫秒廣播一次自己的狀態給導演與組員
export const STATUS_INTERVAL_MS = 4000;

// 被監看的畫面斷掉後，等多久才重新要求一次
export const REWATCH_DELAY_MS = 3500;

// localStorage 的鍵名
export const STORE = {
  sessions: 'zhizi.sessions',
  devices: 'zhizi.devices',
  crewName: 'zhizi.crewName',
};

// 每個串流在 VDO.Ninja 上的 ID：房間代碼加角色，只用英數字和底線
export function streamIdOf(room, role) {
  return `${room}_${role}`;
}

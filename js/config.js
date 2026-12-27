// 智子：全域設定
// 這裡集中放所有「之後可能要調整」的數值，其他檔案只讀不改。

export const APP = {
  name: '智子',
  version: '0.10.2', // Mac 一定錄橫的、換鏡頭確認、整鏡一起存檔、打字也看得到倒數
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

// 錄影規格（Phase 2 先固定；Phase 3 會改成導演在設定面板推送）
export const RECORD = {
  fps: 24,                 // 時間軸 24 格
  videoBitsPerSecond: 60_000_000, // 主鏡頭：位元率越高越好（實際值由錄影設定決定）
  audioBitsPerSecond: 192_000,
  sliceMs: 10_000,         // 每 10 秒寫一段進儲存空間，長鏡頭也不會吃光記憶體
  maxLongEdge: 8192,       // 畫布最長邊上限：照相機實際大小，不縮小
  // 依序嘗試的檔案格式：iPhone Safari 只支援 mp4，Chrome 兩種都可能
  mimeTypes: [
    'video/mp4;codecs=avc1.640028,mp4a.40.2',
    'video/mp4;codecs=avc1,mp4a.40.2',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ],
};

// 導演按下開錄後，多久沒收到演員確認就重送、多久算失敗
export const REC_ACK = {
  retryMs: 1500,
  giveUpMs: 12_000,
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
  me: 'zhizi.me', // 這台裝置知道的房間，和上次選的身分
};

// 每個串流在 VDO.Ninja 上的 ID：房間代碼加角色，只用英數字和底線
export function streamIdOf(room, role) {
  return `${room}_${role}`;
}

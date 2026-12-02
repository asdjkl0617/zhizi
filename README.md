# 智子

《A0000》拍攝現場的監看與錄影工具。兩位演員透過智子視訊通話，導演和組員用自己的手機或電腦即時監看。

連線使用 [VDO.Ninja SDK](https://github.com/steveseguin/ninjasdk)（點對點 WebRTC，免費），網站本身是純靜態檔案，不需要伺服器。

## 使用方式

1. 導演用電腦打開網站首頁，按「建立場次」。
2. 把四條連結分別傳給：戶外演員（手機）、房間演員（Mac 用 Chrome）、組員（四人共用）、導演自己。手機可以直接掃 QR Code。
3. 演員打開連結，確認鏡頭後按「加入通話」。
4. 導演按「進入導演室」，看到兩個畫面後按「開啟聲音」。

## 本機測試

相機只能在 https 或 localhost 使用。

```bash
cd zhizi
python3 -m http.server 8765
# 打開 http://localhost:8765/
```

任何角色的連結後面加上 `&mock=1` 就是**模擬模式**：不連網路，用假畫面跑完整個介面。加上 `&debug=1` 會在主控台印出 SDK 的連線紀錄。

## 檔案結構

```
index.html              進入點
css/zhizi.css           樣式（設計 B「質子展開」與 SkyTalk 演員端）
js/main.js              路由
js/config.js            全域設定（擷取規格、位元率、儲存鍵名）
js/links.js             場次、邀請連結、導演金鑰驗證
js/net.js               連線層（VDO.Ninja SDK 包裝與模擬模式）
js/media.js             相機、麥克風、音量表、防止螢幕關閉
js/util.js              共用小工具
js/views/home.js        首頁：建立場次、四條連結
js/views/director.js    導演室
js/views/crew.js        組員監看
js/views/actor.js       演員端（SkyTalk 風格通話）
js/views/monitor.js     監看畫面元件
js/vendor/              VDO.Ninja SDK v1.6.2（MPL-2.0）、qrcode-generator 1.4.4（MIT）
```

## 進度

- [x] Phase 1：骨架與連線
- [ ] Phase 2：錄影核心（24 格畫布錄影、遠端開停、場次鏡次檔名）
- [ ] Phase 3：現場功能（同步標記、打點、設定推送）
- [ ] Phase 4：打磨與實測

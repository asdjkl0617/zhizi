#!/bin/bash
# 智子：把影片整理成固定 24 格（給 Premiere / DaVinci 剪接用）
#
# 用法：
#   1. 把這個檔案放進裝著智子影片的資料夾，連點兩下執行。
#   2. 或在「終端機」輸入：bash conform-24.command 影片資料夾
# 整理好的檔案會放在同一個資料夾裡的「24p」子資料夾，原始檔不會被改動。
#
# 為什麼需要：瀏覽器錄的檔案每一格都是好的，但時間標記會前後飄半格。
# 直接丟進 24 格的時間軸，剪接軟體會丟掉一些格、重複一些格，看起來一頓一頓。
#
# 兩種處理：
#   無損：本來就是 24 格的檔案，只把時間標記對齊，畫面和聲音一個位元都不改。
#   重壓：格率不是 24 的檔案（例如 Chrome 錄 30 格），才重新壓縮。
#
# 需要先安裝 ffmpeg：在終端機輸入  brew install ffmpeg
# （還沒有 Homebrew 的話，先到 https://brew.sh 照首頁的指令安裝）

set -u
DIR="${1:-$(cd "$(dirname "$0")" && pwd)}"
cd "$DIR" || { echo "找不到資料夾：$DIR"; exit 1; }

pause() { if [ -t 0 ]; then read -r -p "按 Enter 關閉" _; fi; }

# 連點兩下執行時，有些電腦找不到 Homebrew 裝的程式，先補上路徑
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
if ! command -v ffmpeg >/dev/null 2>&1 || ! command -v ffprobe >/dev/null 2>&1; then
  echo "找不到 ffmpeg。請先在終端機輸入：brew install ffmpeg"
  pause
  exit 1
fi

mkdir -p 24p
shopt -s nullglob nocaseglob
files=( *.mp4 *.webm *.mov )
if [ ${#files[@]} -eq 0 ]; then
  echo "這個資料夾裡沒有 mp4、webm 或 mov 影片：$DIR"
  pause
  exit 0
fi

# 每一格依序排進下一個 24 格的位置；真的有掉格（落後超過一格半）才往後跳，聲音才對得上
SLOT='PTS*TB*24'
COPY_TS="if(eq(N,0),round($SLOT),if(gt($SLOT-(PREV_OUTPTS+1),1.5),round($SLOT),PREV_OUTPTS+1))"
# 重壓用：另外多一條，來源比 24 格快的時候，多出來的格丟掉
ENC_TS="24000/24*if(eq(N,0),round(PTS/1000),if(gt(PTS/1000-(PREV_OUTPTS/1000+1),1.5),round(PTS/1000),if(lt(PTS/1000-(PREV_OUTPTS/1000+1),-1.5),PREV_OUTPTS/1000,PREV_OUTPTS/1000+1)))"

ok=0; fail=0
for f in "${files[@]}"; do
  base="${f%.*}"
  out="24p/${base}_24p.mp4"
  if [ -e "$out" ]; then echo "略過（已整理過）：$f"; continue; fi

  # 能不能無損：H.264 或 HEVC、沒有 B 格，而且總格數跟 24 格的長度差不到 0.1 秒以上
  codec=$(ffprobe -v error -select_streams v:0 -show_entries stream=codec_name -of csv=p=0 "$f" | head -1 | tr -d ',\r')
  bframes=$(ffprobe -v error -select_streams v:0 -show_entries stream=has_b_frames -of csv=p=0 "$f" | head -1 | tr -d ',\r')
  extra=$(ffprobe -v error -select_streams v:0 -show_entries packet=pts_time -of csv=p=0 "$f" | tr -d ',\r' \
    | awk '$1!="N/A" && $1!="" { t=$1+0; if (!n || t<a) a=t; if (!n || t>b) b=t; n++ } END { if (n<2) print 999; else printf "%.2f", (n-1) - (b-a)*24 }')
  mode="重壓"
  case "$codec" in h264|hevc)
    if [ "$bframes" = "0" ] && awk "BEGIN { exit !($extra < 2.4) }"; then mode="無損"; fi ;;
  esac

  echo "整理中（$mode）：$f"
  if [ "$mode" = "無損" ]; then
    ffmpeg -nostdin -hide_banner -loglevel error -y -i "$f" -map 0:v:0 -map "0:a:0?" -c copy \
      -bsf:v "setts=time_base=1/24:duration=1:ts='$COPY_TS'" -movflags +faststart "$out"
  else
    ffmpeg -nostdin -hide_banner -loglevel error -stats -y -i "$f" -map 0:v:0 -map "0:a:0?" \
      -vf "settb=1/24000,setpts='$ENC_TS',fps=24" -r 24 \
      -c:v libx264 -preset medium -crf 12 -pix_fmt yuv420p \
      -c:a aac -b:a 256k -ar 48000 -movflags +faststart "$out"
  fi
  if [ $? -eq 0 ] && [ -s "$out" ]; then ok=$((ok+1)); else echo "失敗：$f"; rm -f "$out"; fail=$((fail+1)); fi
done

echo ""
echo "完成：成功 $ok 個，失敗 $fail 個。檔案在：$DIR/24p"
pause

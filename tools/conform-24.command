#!/bin/bash
# 智子：把備份影片轉成固定 24 格（給 Premiere / DaVinci 剪接用）
#
# 用法：
#   1. 把這個檔案放進裝著智子影片的資料夾，連點兩下執行。
#   2. 或在「終端機」輸入：bash conform-24.command 影片資料夾
# 轉好的檔案會放在同一個資料夾裡的「24p」子資料夾，原始檔不會被改動。
#
# 需要先安裝 ffmpeg：在終端機輸入  brew install ffmpeg
# （還沒有 Homebrew 的話，先到 https://brew.sh 照首頁的指令安裝）

set -u
DIR="${1:-$(cd "$(dirname "$0")" && pwd)}"
cd "$DIR" || { echo "找不到資料夾：$DIR"; exit 1; }

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "找不到 ffmpeg。請先在終端機輸入：brew install ffmpeg"
  read -r -p "按 Enter 關閉" _
  exit 1
fi

mkdir -p 24p
shopt -s nullglob nocaseglob
files=( *.mp4 *.webm *.mov )
if [ ${#files[@]} -eq 0 ]; then
  echo "這個資料夾裡沒有 mp4、webm 或 mov 影片：$DIR"
  read -r -p "按 Enter 關閉" _
  exit 0
fi

ok=0; fail=0
for f in "${files[@]}"; do
  base="${f%.*}"
  out="24p/${base}_24p.mp4"
  if [ -e "$out" ]; then echo "略過（已轉過）：$f"; continue; fi
  echo "轉檔中：$f"
  # fps=24 + cfr：補格或丟格，變成真正固定 24 格；聲音轉成 48kHz AAC，跟攝影機素材對齊
  if ffmpeg -hide_banner -loglevel error -stats -i "$f" \
      -vf "fps=24" -fps_mode cfr -r 24 \
      -c:v libx264 -preset veryfast -crf 16 -pix_fmt yuv420p \
      -c:a aac -b:a 192k -ar 48000 \
      -movflags +faststart "$out"; then
    ok=$((ok+1))
  else
    echo "失敗：$f"; rm -f "$out"; fail=$((fail+1))
  fi
done

echo ""
echo "完成：成功 $ok 個，失敗 $fail 個。檔案在：$DIR/24p"
read -r -p "按 Enter 關閉" _

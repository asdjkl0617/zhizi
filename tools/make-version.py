#!/usr/bin/env python3
"""智子：產生 version.json（開發用）。

每次改版推上 GitHub 前執行一次：
    python3 tools/make-version.py

它會讀 js/config.js 裡的版本號，列出網站所有檔案，寫進 version.json。
網站打開時會比對這個檔案，發現有新版就自動更新快取再重新載入。
"""
import json
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parent.parent
config = (ROOT / "js" / "config.js").read_text(encoding="utf-8")
version = re.search(r"version:\s*'([^']+)'", config).group(1)

files = ["index.html"]
for folder in ("css", "js"):
    for path in sorted((ROOT / folder).rglob("*")):
        if path.is_file() and path.suffix in (".js", ".css"):
            files.append(path.relative_to(ROOT).as_posix())

(ROOT / "version.json").write_text(
    json.dumps({"version": version, "files": files}, ensure_ascii=False, indent=2) + "\n",
    encoding="utf-8",
)
print(f"version.json：{version}，{len(files)} 個檔案")

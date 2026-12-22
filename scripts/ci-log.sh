#!/bin/bash
# 运行命令，并把输出的最后一部分写成 GitHub 提示（不登录也能看到）
# 用法：ci-log.sh <名称> <命令…>
name=$1; shift
log=$(mktemp)
"$@" 2>&1 | tee "$log"; code=${PIPESTATUS[0]}
level=notice; [ "$code" = 0 ] || level=error
node -e '
const t = require("fs").readFileSync(process.argv[1], "utf8").replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/).filter((l) => l.trim() && !/^\s*(Compiling|Downloaded|Downloading) /.test(l)).join("\n").slice(-12000);
const esc = (s) => s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
console.log(`::${process.argv[2]} title=${process.argv[3]}::${esc(t || "（没有输出）")}`);
' "$log" "$level" "$name"
exit "$code"

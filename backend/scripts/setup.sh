#!/usr/bin/env bash
# Notes Anywhere 后端一键初始化。
#
#   cd backend && npm run setup
#
# 做的事：
#   1. 检查 Cloudflare 登录（未登录则引导 wrangler login）
#   2. 查找名为 notes-anywhere 的 D1；没有就新建（绝不触碰账号内其他数据库）
#   3. 把 database_id 回填到 wrangler.jsonc
#   4. 部署 Worker
#   5. 远程应用 migrations 建表（幂等，可重复执行）
#   6. 生成随机 API_TOKEN 并保存为 secret（已存在则跳过）
#   7. 可选配置 AI（AI_API_BASE_URL / AI_MODEL 写入 wrangler.jsonc，AI_API_KEY 存 secret）
#
# 非交互环境（CI 等）跳过 AI 询问；可用环境变量 NA_AI_BASE_URL / NA_AI_MODEL 预置。
set -euo pipefail
cd "$(dirname "$0")/.."

DB_NAME="notes-anywhere"
say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }

say "检查 Cloudflare 登录"
if ! npx wrangler whoami >/dev/null 2>&1; then
  echo "未登录，开始浏览器授权（CI 等无浏览器环境请设置 CLOUDFLARE_API_TOKEN 后重跑）"
  npx wrangler login
fi

say "查找数据库 ${DB_NAME}（不存在则新建；不会触碰账号内其他数据库）"
DB_ID="$(npx wrangler d1 list --json 2>/dev/null | node -e '
  let s = "";
  process.stdin.on("data", (d) => (s += d)).on("end", () => {
    let id = "";
    try {
      const list = JSON.parse(s);
      const hit = (Array.isArray(list) ? list : []).find((d) => d.name === "notes-anywhere");
      if (hit) id = hit.uuid || hit.id || hit.database_id || "";
    } catch {}
    process.stdout.write(String(id));
  });' || true)"
if [ -z "$DB_ID" ]; then
  echo "不存在，创建新数据库…"
  CREATE_OUT="$(npx wrangler d1 create "$DB_NAME" 2>&1)" || { echo "$CREATE_OUT"; exit 1; }
  DB_ID="$(printf '%s' "$CREATE_OUT" | grep -Eo '[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}' | head -1 || true)"
  [ -n "$DB_ID" ] || { echo "无法从输出中解析 database_id：\n$CREATE_OUT"; exit 1; }
  echo "已创建 $DB_NAME（$DB_ID）"
else
  echo "使用已有数据库 $DB_NAME（$DB_ID）"
fi

say "把 database_id 写入 wrangler.jsonc"
node -e '
  const fs = require("fs");
  const id = process.argv[1];
  let s = fs.readFileSync("wrangler.jsonc", "utf8");
  if (!/"database_id":\s*"/.test(s)) { console.error("wrangler.jsonc 里没有 database_id 字段"); process.exit(1); }
  fs.writeFileSync("wrangler.jsonc", s.replace(/"database_id":\s*"[^"]*"/, `"database_id": "${id}"`));
  console.log("database_id =", id);
' "$DB_ID"

DO_AI=""
if [ -t 0 ]; then
  read -r -p "现在配置 AI 吗？不配也能用划线/批注，之后随时可配 (y/N) " DO_AI
fi
if [ "${DO_AI:-}" = "y" ] || [ "${DO_AI:-}" = "Y" ] || [ -n "${NA_AI_BASE_URL:-}" ]; then
  say "配置 AI"
  AI_URL="${NA_AI_BASE_URL:-}"
  AI_MODEL="${NA_AI_MODEL:-}"
  if [ -t 0 ]; then
    [ -n "$AI_URL" ] || read -r -p "AI_API_BASE_URL（OpenAI 兼容基地址）[https://api.deepseek.com]: " AI_URL
    [ -n "$AI_MODEL" ] || read -r -p "AI_MODEL [deepseek-chat]: " AI_MODEL
  fi
  AI_URL="${AI_URL:-https://api.deepseek.com}"
  AI_MODEL="${AI_MODEL:-deepseek-chat}"
  node -e '
    const fs = require("fs");
    const [url, model] = process.argv.slice(1);
    let s = fs.readFileSync("wrangler.jsonc", "utf8");
    const block = `"vars": {
      // AI 明文配置随代码部署；API Key 是 secret（AI_API_KEY），不进仓库
      "AI_API_BASE_URL": "${url}",
      "AI_MODEL": "${model}"
    },`;
    if (/"vars"\s*:\s*\{/.test(s)) s = s.replace(/"vars"\s*:\s*\{[^}]*\},?/, block);
    else s = s.replace(/("compatibility_date"[^\n]*\n)/, `$1\n  ${block}\n`);
    fs.writeFileSync("wrangler.jsonc", s);
    console.log(`AI_API_BASE_URL=${url}  AI_MODEL=${model}`);
  ' "$AI_URL" "$AI_MODEL"
fi

say "部署 Worker"
npx wrangler deploy

say "远程建表（应用 migrations，幂等）"
npx wrangler d1 migrations apply DB --remote

say "配置 API_TOKEN"
SECRET_LIST="$(npx wrangler secret list 2>/dev/null || echo '[]')"
HAS_TOKEN="$(printf '%s' "$SECRET_LIST" | node -e '
  let s = "";
  process.stdin.on("data", (d) => (s += d)).on("end", () => {
    let ok = false;
    try { const j = JSON.parse(s); ok = Array.isArray(j) && j.some((x) => x.name === "API_TOKEN"); } catch {}
    process.stdout.write(ok ? "yes" : "no");
  });')"
if [ "$HAS_TOKEN" = "yes" ]; then
  echo "API_TOKEN 已存在，跳过（更换：npx wrangler secret put API_TOKEN）"
else
  TOKEN="$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')"
  printf '%s' "$TOKEN" | npx wrangler secret put API_TOKEN
  echo ""
  echo "已生成 API_TOKEN，请保存（插件选项页要填同一个值）："
  echo "    $TOKEN"
fi

if [ "${DO_AI:-}" = "y" ] || [ "${DO_AI:-}" = "Y" ] || [ -n "${NA_AI_BASE_URL:-}" ]; then
  echo ""
  echo "还差最后一步：模型 API Key（输入时隐藏）"
  npx wrangler secret put AI_API_KEY
fi

say "完成"
cat <<'TIP'
后端地址见上方 deploy 输出（https://notes-anywhere.<子域>.workers.dev）。

别忘了：database_id 已写入 wrangler.jsonc，请提交推送，让 CI 构建绑定同一个库：
    git add wrangler.jsonc && git commit -m "chore: 绑定 D1 database_id" && git push

插件端：chrome://extensions → Notes Anywhere → 选项 → 填后端地址与 API_TOKEN。
TIP

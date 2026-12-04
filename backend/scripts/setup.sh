#!/usr/bin/env bash
# 交互式 CLI 初始化；Cloudflare Workers Builds 使用 npm run deploy，无需此脚本。
set -euo pipefail
cd "$(dirname "$0")/.."

say() { printf '\n==> %s\n' "$*"; }

say "检查 Cloudflare 登录"
if ! npx wrangler whoami >/dev/null 2>&1; then
  if [ ! -t 0 ] || [ -n "${CLOUDFLARE_API_TOKEN:-}" ]; then
    echo "Cloudflare 鉴权失败，请检查 CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID。" >&2
    exit 1
  fi
  npx wrangler login
fi

say "部署 Worker、自动绑定 D1 并应用远程迁移"
npm run deploy

say "检查 API_TOKEN"
# 查询失败时直接退出，不把错误当成 secret 不存在，避免重置已有令牌。
SECRET_LIST="$(npx wrangler secret list)"
HAS_TOKEN="$(printf '%s' "$SECRET_LIST" | node -e '
  let s = "";
  process.stdin.on("data", d => s += d).on("end", () => {
    const list = JSON.parse(s);
    if (!Array.isArray(list)) throw new Error("Unexpected secret list");
    process.stdout.write(list.some(x => x.name === "API_TOKEN") ? "yes" : "no");
  });
')"
if [ "$HAS_TOKEN" = "yes" ]; then
  echo "API_TOKEN 已存在，保留原值。"
elif [ -n "${NA_API_TOKEN:-}" ]; then
  printf '%s' "$NA_API_TOKEN" | npx wrangler secret put API_TOKEN
  echo "已使用 NA_API_TOKEN 配置令牌。"
elif [ -t 0 ]; then
  TOKEN="$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')"
  printf '%s' "$TOKEN" | npx wrangler secret put API_TOKEN
  printf '\n请妥善保存 API_TOKEN（插件选项页要填同一个值）：\n%s\n' "$TOKEN"
else
  echo "首次非交互初始化需要设置 NA_API_TOKEN（随机长令牌），或在控制台添加 API_TOKEN secret 后重试。" >&2
  exit 1
fi

# AI 可在控制台 Settings → Variables and Secrets 中配置，不影响基本功能。
# 保留原先 NA_AI_* 非交互接口；需要配置时使用 Wrangler 的 secret bulk，
# 避免修改公共模板或覆盖已有的其他变量。
DO_AI=""
if [ -t 0 ]; then
  read -r -p "现在配置 AI 吗？不配也能用划线/批注 (y/N) " DO_AI
fi
if [ "${DO_AI:-}" = "y" ] || [ "${DO_AI:-}" = "Y" ] || [ -n "${NA_AI_BASE_URL:-}${NA_AI_MODEL:-}${NA_AI_API_KEY:-}" ]; then
  AI_URL="${NA_AI_BASE_URL:-}"
  AI_MODEL="${NA_AI_MODEL:-}"
  AI_KEY="${NA_AI_API_KEY:-}"
  if [ -t 0 ]; then
    [ -n "$AI_URL" ] || read -r -p "AI_API_BASE_URL [https://api.deepseek.com]: " AI_URL
    [ -n "$AI_MODEL" ] || read -r -p "AI_MODEL [deepseek-chat]: " AI_MODEL
    if [ -z "$AI_KEY" ]; then
      read -r -s -p "AI_API_KEY（留空则保留已有 key）: " AI_KEY
      printf '\n'
    fi
  elif [ -z "$AI_URL" ] || [ -z "$AI_MODEL" ] || [ -z "$AI_KEY" ]; then
    echo "非交互配置 AI 需要同时设置 NA_AI_BASE_URL、NA_AI_MODEL、NA_AI_API_KEY。" >&2
    exit 1
  fi
  # 通过 stdin 传递，避免将 key 写入仓库或命令行参数。
  NA_AI_BASE_URL="${AI_URL:-https://api.deepseek.com}" NA_AI_MODEL="${AI_MODEL:-deepseek-chat}" NA_AI_API_KEY="$AI_KEY" node -e '
    const {NA_AI_BASE_URL, NA_AI_MODEL, NA_AI_API_KEY} = process.env;
    console.log(JSON.stringify({
      AI_API_BASE_URL: NA_AI_BASE_URL,
      AI_MODEL: NA_AI_MODEL,
      ...(NA_AI_API_KEY ? {AI_API_KEY: NA_AI_API_KEY} : {})
    }));
  ' | npx wrangler secret bulk
fi

say "完成"
echo "插件端：chrome://extensions → Notes Anywhere → 选项 → 填 Worker 地址与 API_TOKEN。"
echo "Wrangler 可能在本地回填数据库 ID；公共仓库不需要提交账户专属 ID。"

# mShots Proxy

基于 Cloudflare Workers 的 WordPress mShots 网站截图服务反向代理，带边缘缓存。

## 工作原理

反代 `https://s3.wp.com/mshots/v1/`，自动处理 Referer 反盗链，并使用 Cloudflare 边缘缓存加速：

- 真实截图缓存 **7 天**
- 占位图缓存 **2 分钟**（让后续请求能拿到生成完成的真实截图）

## API

```
https://mshots-proxy.uwings.workers.dev/mshots/v1/{域名}?w={宽}&h={高}
```

示例：

```
https://mshots-proxy.uwings.workers.dev/mshots/v1/www.iotheme.cn?w=400&h=300
```

| 参数 | 说明 | 示例 |
|------|------|------|
| `{域名}` | 目标网站域名（不含 http://） | `www.iotheme.cn` |
| `w` | 截图宽度（像素） | `400` |
| `h` | 截图高度（像素） | `300` |

## 部署

### 前置条件

- [Node.js](https://nodejs.org/) 18+
- Cloudflare 账号

### 步骤

```bash
# 安装依赖
npm install

# 登录 Cloudflare（会打开浏览器授权）
npx wrangler login

# 本地测试（可选）
npm run dev
# 访问 http://localhost:8787/mshots/v1/www.iotheme.cn?w=400&h=300

# 部署
npm run deploy
```

部署后会得到一个 `https://mshots-proxy.<你的子域>.workers.dev` 地址。

## 缓存预热

收录大量网址时，建议提前批量请求以初始化缓存，避免访客首次访问时等待截图生成（约 8 秒）。

### 使用方法

1. 将所有域名写入 `domains.txt`（每行一个，不含 `http://`）：

```
www.iotheme.cn
github.com
google.com
```

2. 运行预热脚本：

```bash
npm run warmup
# 或直接：node scripts/warmup.mjs
```

### 预热参数

| 参数 | 默认值 | 说明 |
|------|--------|------|
| `--width` | 400 | 截图宽度 |
| `--height` | 300 | 截图高度 |
| `--concurrency` | 10 | 并发请求数 |
| `--delay` | 20000 | 两轮请求间隔（毫秒） |
| `--file` | domains.txt | 域名文件路径 |

```bash
# 高清截图
node scripts/warmup.mjs --width=800 --height=600

# 降低并发（如果错误率偏高）
node scripts/warmup.mjs --concurrency=5 --delay=30000
```

脚本会执行两轮请求：第一轮触发截图生成，等待 20 秒后第二轮获取真实截图并缓存。

## 手动清除缓存（可选）

设置 `PURGE_TOKEN` 环境变量后，可手动刷新指定域名的缓存：

```bash
curl -X POST "https://mshots-proxy.uwings.workers.dev/purge?url=www.iotheme.cn" \
  -H "Authorization: Bearer YOUR_TOKEN"
```

不设置则禁用此功能，正常使用不需要。

## 配置

编辑 `wrangler.toml` 可修改 Worker 名称或绑定自定义域名。

## 文件结构

```
├── src/
│   └── index.js        # Worker 主代码
├── scripts/
│   └── warmup.mjs      # 缓存预热脚本
├── domains.txt         # 域名列表（预热用）
├── wrangler.toml       # Cloudflare Workers 配置
├── package.json
└── .dev.vars           # 本地环境变量（可选）
```

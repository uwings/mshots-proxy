#!/usr/bin/env node
/**
 * 截图缓存预热脚本
 *
 * 用途：批量请求 Worker 代理，提前触发 mShots 截图生成并缓存。
 *       这样真实访客访问时直接命中缓存（HIT），秒开图片。
 *
 * 用法：
 *   1. 把所有域名写入 domains.txt（每行一个，不含 http://）
 *   2. node scripts/warmup.mjs
 *
 * 可选参数：
 *   node scripts/warmup.mjs --width=800 --height=600   # 指定截图尺寸
 *   node scripts/warmup.mjs --concurrency=15            # 并发数（默认 10）
 *   node scripts/warmup.mjs --delay=20000               # 两轮请求间隔毫秒（默认 20000）
 *   node scripts/warmup.mjs --file=domains.txt          # 域名文件路径
 */

import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------- 配置 ----------

const PROXY_BASE = 'https://mshots-proxy.uwings.workers.dev/mshots/v1';

// 解析命令行参数
function parseArgs() {
  const args = {};
  for (const arg of process.argv.slice(2)) {
    const [key, val] = arg.replace(/^--/, '').split('=');
    args[key] = val;
  }
  return {
    width: args.width || '400',
    height: args.height || '300',
    concurrency: parseInt(args.concurrency || '10', 10),
    delay: parseInt(args.delay || '20000', 10),
    file: args.file || 'domains.txt',
  };
}

const config = parseArgs();

// ---------- 读取域名列表 ----------

const __dirname = dirname(fileURLToPath(import.meta.url));
const filePath = resolve(__dirname, '..', config.file);

let domains;
try {
  const raw = readFileSync(filePath, 'utf-8');
  domains = raw
    .split('\n')
    .map((d) => d.trim())
    .filter((d) => d && !d.startsWith('#')); // 去空行和注释
} catch {
  console.error(`\x1b[31m✗ 无法读取 ${filePath}\x1b[0m`);
  console.error(`  请先创建 domains.txt，每行一个域名（不含 http://）：`);
  console.error(`  示例：www.iotheme.cn`);
  process.exit(1);
}

if (domains.length === 0) {
  console.error('\x1b[31m✗ domains.txt 中没有有效的域名\x1b[0m');
  process.exit(1);
}

console.log(`
╔══════════════════════════════════════╗
║       mShots 缓存预热脚本            ║
╠══════════════════════════════════════╣
  域名数量:   ${domains.length}
  截图尺寸:   ${config.width}×${config.height}
  并发数:     ${config.concurrency}
  间隔时间:   ${config.delay / 1000}s
  代理地址:   ${PROXY_BASE}
╚══════════════════════════════════════╝
`);

// ---------- 核心逻辑 ----------

/**
 * 带并发限制的批量请求
 */
async function batchRequest(domains, passLabel) {
  const results = { hit: 0, miss: 0, placeholder: 0, screenshot: 0, error: 0 };
  let completed = 0;
  let index = 0;

  async function worker() {
    while (index < domains.length) {
      const current = index++;
      const domain = domains[current];
      const url = `${PROXY_BASE}/${domain}?w=${config.width}&h=${config.height}`;

      try {
        const resp = await fetch(url);
        const cacheStatus = resp.headers.get('x-proxy-cache') || '?';
        const shotType = resp.headers.get('x-screenshot-type') || '?';

        if (cacheStatus === 'HIT') results.hit++;
        else results.miss++;

        if (shotType === 'placeholder') results.placeholder++;
        else results.screenshot++;

        // 如果不是图片，算错误
        const ct = resp.headers.get('content-type') || '';
        if (!ct.startsWith('image/')) {
          results.error++;
        }
      } catch (e) {
        results.error++;
      }

      completed++;
      if (completed % 50 === 0 || completed === domains.length) {
        const pct = ((completed / domains.length) * 100).toFixed(1);
        process.stdout.write(
          `\r  [${passLabel}] ${completed}/${domains.length} (${pct}%) — ` +
          `缓存命中: ${results.hit} | 新生成: ${results.miss} | ` +
          `占位图: ${results.placeholder} | 真实截图: ${results.screenshot} | 错误: ${results.error}   `
        );
      }
    }
  }

  // 启动并发 worker
  const workers = Array.from({ length: config.concurrency }, () => worker());
  await Promise.all(workers);

  console.log(''); // 换行
  return results;
}

// ---------- 执行两轮预热 ----------

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// 第一轮：触发截图生成（大部分会返回占位图）
console.log('▶ 第一轮：触发截图生成...');
const pass1 = await batchRequest(domains, '轮次1');

// 等待 mShots 后台生成截图
console.log(`\n⏳ 等待 ${config.delay / 1000} 秒，让 mShots 生成截图...\n`);
await sleep(config.delay);

// 第二轮：获取真实截图并缓存
console.log('▶ 第二轮：获取并缓存真实截图...');
const pass2 = await batchRequest(domains, '轮次2');

// ---------- 汇总 ----------

console.log(`
╔══════════════════════════════════════╗
║            预热完成汇总              ║
╠══════════════════════════════════════╣
  总域名数:     ${domains.length}

  第一轮（触发生成）:
    真实截图:   ${pass1.screenshot}
    占位图:     ${pass1.placeholder}
    错误:       ${pass1.error}

  第二轮（缓存确认）:
    缓存命中:   ${pass2.hit}
    新生成:     ${pass2.miss}
    真实截图:   ${pass2.screenshot}
    仍为占位图: ${pass2.placeholder}
    错误:       ${pass2.error}

  ${pass2.screenshot > pass1.screenshot
    ? '✅ 多数截图已成功生成并缓存'
    : '⚠ 部分截图可能仍在生成中，可稍后重新运行'}
╚══════════════════════════════════════╝
`);

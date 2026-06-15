/**
 * mShots Reverse Proxy — Cloudflare Workers
 *
 * 反代 https://s3.wp.com/mshots/v1/{host}?w={width}&h={height}
 * 使用 Cloudflare 边缘缓存，定期自动刷新。
 *
 * 缓存策略：
 *   - 真实截图（>10KB）：缓存 7 天
 *   - 占位图（<10KB）：缓存 2 分钟，让后续请求能拿到真实截图
 *
 * 用法（部署后）：
 *   https://your-worker.mshots-proxy.workers.dev/mshots/v1/www.iotheme.cn?w=400&h=300
 */

const UPSTREAM_BASE = 'https://s3.wp.com';

// 缓存 TTL（秒）
const CACHE_TTL = 7 * 24 * 60 * 60;        // 真实截图：7 天
const PLACEHOLDER_TTL = 120;                // 占位图：2 分钟

// 占位图判定阈值（字节）。mShots 占位图通常 < 10KB
const PLACEHOLDER_SIZE_THRESHOLD = 10240;

// ---------- 路由 ----------

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // 健康检查
    if (url.pathname === '/' || url.pathname === '/health') {
      return jsonResponse({ status: 'ok', service: 'mshots-proxy' });
    }

    // 手动清除单个缓存
    if (url.pathname === '/purge' && request.method === 'POST') {
      return handlePurge(request, url, env, ctx);
    }

    // 仅允许 /mshots/ 路径
    if (!url.pathname.startsWith('/mshots/')) {
      return new Response('Not Found', { status: 404 });
    }

    return proxyMshots(url, ctx);
  },
};

// ---------- 核心代理逻辑 ----------

async function proxyMshots(url, ctx) {
  // 拼接上游 URL（保留原始 path 和 query）
  const upstreamUrl = UPSTREAM_BASE + url.pathname + url.search;

  // 1. 查边缘缓存
  const cache = caches.default;
  const cacheKey = new Request(upstreamUrl, { method: 'GET' });
  const cached = await cache.match(cacheKey);
  if (cached) {
    const resp = new Response(cached.body, cached);
    resp.headers.set('X-Proxy-Cache', 'HIT');
    return resp;
  }

  // 2. 请求上游
  let upstreamResp;
  try {
    upstreamResp = await fetch(upstreamUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
        Accept: 'image/webp,image/apng,image/*,*/*;q=0.8',
        Referer: 'https://wordpress.com/',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      cf: { cacheTtl: 0 }, // 不用 CF 自带的 fetch 缓存，由我们控制
    });
  } catch {
    return new Response('Bad Gateway: upstream unreachable', { status: 502 });
  }

  if (!upstreamResp.ok) {
    return new Response(`Upstream returned ${upstreamResp.status}`, {
      status: 502,
    });
  }

  // 3. 读取 body 判断是占位图还是真实截图
  const contentType = upstreamResp.headers.get('content-type') || 'image/jpeg';
  const body = await upstreamResp.arrayBuffer();
  const bodySize = body.byteLength;

  const isPlaceholder = bodySize < PLACEHOLDER_SIZE_THRESHOLD;
  const ttl = isPlaceholder ? PLACEHOLDER_TTL : CACHE_TTL;

  // 4. 构建响应
  const resp = new Response(body, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': `public, max-age=${ttl}, s-maxage=${ttl}`,
      'X-Proxy-Cache': 'MISS',
      'X-Screenshot-Type': isPlaceholder ? 'placeholder' : 'screenshot',
      'Access-Control-Allow-Origin': '*',
    },
  });

  // 5. 写入边缘缓存
  ctx.waitUntil(cache.put(cacheKey, resp.clone()));

  return resp;
}

// ---------- 手动清除缓存 ----------

async function handlePurge(request, url, env, ctx) {
  const auth = request.headers.get('Authorization');
  const expected = `Bearer ${env.PURGE_TOKEN || ''}`;
  if (!env.PURGE_TOKEN || auth !== expected) {
    return new Response('Unauthorized', { status: 401 });
  }

  const target = url.searchParams.get('url'); // 例如 www.iotheme.cn
  if (!target) {
    // 从 body 读取
    try {
      const body = await request.json();
      const t = body.url;
      if (t) {
        return doPurge(t, ctx);
      }
    } catch {
      // ignore
    }
    return new Response('Missing "url" parameter', { status: 400 });
  }

  return doPurge(target, ctx);
}

async function doPurge(target, ctx) {
  const cache = caches.default;
  // 清除带 w/h 参数的常见组合（以及无参数版本）
  const purgeUrls = [
    `${UPSTREAM_BASE}/mshots/v1/${target}`,
    `${UPSTREAM_BASE}/mshots/v1/${target}?w=200&h=150`,
    `${UPSTREAM_BASE}/mshots/v1/${target}?w=400&h=300`,
    `${UPSTREAM_BASE}/mshots/v1/${target}?w=600&h=450`,
    `${UPSTREAM_BASE}/mshots/v1/${target}?w=800&h=600`,
    `${UPSTREAM_BASE}/mshots/v1/${target}?w=1200&h=900`,
  ];

  await Promise.all(
    purgeUrls.map((u) => cache.delete(new Request(u, { method: 'GET' })))
  );

  return jsonResponse({ status: 'purged', target, count: purgeUrls.length });
}

// ---------- 工具函数 ----------

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

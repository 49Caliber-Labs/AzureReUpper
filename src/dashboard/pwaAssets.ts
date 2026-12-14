import zlib from 'node:zlib';

function computeCrc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i]!;
    for (let bit = 0; bit < 8; bit++) {
      const mask = -(crc & 1);
      crc = (crc >>> 1) ^ (0xedb88320 & mask);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(computeCrc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/**
 * Generates a crisp RGBA tactical app icon PNG at any square resolution using
 * built-in node:zlib (zero native image dependencies).
 */
export function renderAppIconPng(size: number): Buffer {
  const rawRowLen = 1 + size * 4;
  const raw = Buffer.alloc(rawRowLen * size);
  const center = (size - 1) / 2;
  const radiusOuter = size * 0.39;
  const radiusInner = size * 0.335;
  const ringMid = size * 0.24;
  const ringInner = size * 0.205;
  const coreRadius = size * 0.085;
  const cornerRadius = size * 0.18;

  for (let y = 0; y < size; y++) {
    const rowOffset = y * rawRowLen;
    raw[rowOffset] = 0; // PNG filter type 0 (None)

    for (let x = 0; x < size; x++) {
      const pxOffset = rowOffset + 1 + x * 4;

      // Rounded square mask check (full bleed dark background with rounded bezel highlight)
      const dxCorner = Math.max(cornerRadius - x, 0, x - (size - 1 - cornerRadius));
      const dyCorner = Math.max(cornerRadius - y, 0, y - (size - 1 - cornerRadius));
      const cornerDist = Math.hypot(dxCorner, dyCorner);

      // Base obsidian void (#020617) so iOSicons have zero transparency artifacts
      let r = 2;
      let g = 6;
      let b = 23;
      const a = 255;

      if (cornerDist <= cornerRadius) {
        // Subtle radial glow in center
        const dx = x - center;
        const dy = y - center;
        const dist = Math.hypot(dx, dy);
        const norm = Math.min(1, dist / (size * 0.52));
        const glow = Math.pow(1 - norm, 2.2);

        r = Math.round(6 + glow * 16);
        g = Math.round(14 + glow * 42);
        b = Math.round(32 + glow * 64);

        // Outer green active perimeter ring (#22c55e)
        if (dist <= radiusOuter && dist >= radiusInner) {
          // Reticle gap cuts on diagonals
          const adx = Math.abs(dx);
          const ady = Math.abs(dy);
          if (Math.abs(adx - ady) > size * 0.045) {
            r = 34;
            g = 197;
            b = 94;
          }
        }

        // Inner cyan FinOps ring (#00f0ff)
        if (dist <= ringMid && dist >= ringInner) {
          r = 0;
          g = 240;
          b = 255;
        }

        // Crosshair ticks
        const crossHalf = size * 0.016;
        if (
          (Math.abs(dx) <= crossHalf && dist >= ringMid * 1.08 && dist <= radiusOuter * 1.08) ||
          (Math.abs(dy) <= crossHalf && dist >= ringMid * 1.08 && dist <= radiusOuter * 1.08)
        ) {
          r = 0;
          g = 240;
          b = 255;
        }

        // High-contrast gold center core (#facc15) representing daily USD meter
        if (dist <= coreRadius) {
          r = 250;
          g = 204;
          b = 21;
        }
      }

      raw[pxOffset] = r;
      raw[pxOffset + 1] = g;
      raw[pxOffset + 2] = b;
      raw[pxOffset + 3] = a;
    }
  }

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 6; // RGBA color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Generates a Windows .ico container wrapping a 256x256 RGBA PNG image.
 */
export function renderAppIconIco(): Buffer {
  const png256 = renderAppIconPng(256);
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // Reserved
  header.writeUInt16LE(1, 2); // ICO type
  header.writeUInt16LE(1, 4); // 1 image

  const entry = Buffer.alloc(16);
  entry[0] = 0; // 256 px width
  entry[1] = 0; // 256 px height
  entry[2] = 0; // Palette colors
  entry[3] = 0; // Reserved
  entry.writeUInt16LE(1, 4); // Color planes
  entry.writeUInt16LE(32, 6); // 32 bpp
  entry.writeUInt32LE(png256.length, 8); // Image byte size
  entry.writeUInt32LE(22, 12); // Offset (6 + 16)

  return Buffer.concat([header, entry, png256]);
}

export function renderAppIconSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <radialGradient id="bg" cx="50%" cy="45%" r="60%">
      <stop offset="0%" stop-color="#0f2942"/>
      <stop offset="100%" stop-color="#020617"/>
    </radialGradient>
  </defs>
  <rect width="512" height="512" rx="96" fill="url(#bg)"/>
  <rect x="18" y="18" width="476" height="476" rx="82" fill="none" stroke="#1e293b" stroke-width="6"/>
  <circle cx="256" cy="256" r="186" fill="none" stroke="#22c55e" stroke-width="22" stroke-dasharray="195 36" stroke-linecap="round"/>
  <circle cx="256" cy="256" r="118" fill="none" stroke="#00f0ff" stroke-width="16"/>
  <line x1="256" y1="42" x2="256" y2="118" stroke="#00f0ff" stroke-width="14" stroke-linecap="round"/>
  <line x1="256" y1="394" x2="256" y2="470" stroke="#00f0ff" stroke-width="14" stroke-linecap="round"/>
  <line x1="42" y1="256" x2="118" y2="256" stroke="#00f0ff" stroke-width="14" stroke-linecap="round"/>
  <line x1="394" y1="256" x2="470" y2="256" stroke="#00f0ff" stroke-width="14" stroke-linecap="round"/>
  <circle cx="256" cy="256" r="54" fill="#000000" stroke="#facc15" stroke-width="10"/>
  <text x="256" y="276" text-anchor="middle" font-family="Consolas, monospace" font-weight="900" font-size="60" fill="#fef08a">$</text>
</svg>`;
}

export function renderWebManifestJson(basePath = ''): string {
  const prefix = basePath.endsWith('/') ? basePath.slice(0, -1) : basePath;
  const startUrl = prefix ? prefix : './index.html';
  const iconBase = prefix ? `${prefix}/` : './';

  return JSON.stringify(
    {
      name: 'AzureReUpper FinOps Control Deck',
      short_name: 'AzureReUpper',
      description:
        'Autonomous 60-day Azure & AI hygiene orchestrator with color-coded workflow monitors and high-contrast daily spend controls.',
      start_url: startUrl,
      scope: prefix ? prefix : '.',
      display: 'standalone',
      orientation: 'any',
      background_color: '#020617',
      theme_color: '#020617',
      categories: ['developer', 'finance', 'productivity', 'utilities'],
      icons: [
        {
          src: `${iconBase}icon-192.png`,
          sizes: '192x192',
          type: 'image/png',
          purpose: 'any maskable',
        },
        {
          src: `${iconBase}icon-512.png`,
          sizes: '512x512',
          type: 'image/png',
          purpose: 'any maskable',
        },
        {
          src: `${iconBase}icon.svg`,
          sizes: 'any',
          type: 'image/svg+xml',
          purpose: 'any',
        },
      ],
    },
    null,
    2,
  );
}

export function renderServiceWorkerJs(): string {
  return `const CACHE_NAME = 'azurereupper-shell-v1.3.0';

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE_NAME));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.pathname.includes('/api/control') || url.pathname.includes('/api/status')) {
    return; // Never cache live FinOps telemetry
  }
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
`;
}

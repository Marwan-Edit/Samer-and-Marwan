FROM node:22-bookworm-slim

# تثبيت FFmpeg و FFprobe وأدوات الخطوط الأساسية بأخف حجم ممكن
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    ca-certificates \
    curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# نسخ ملفات الحزم أولاً للاستفادة من Docker Cache
COPY package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund || npm install --omit=dev --no-audit --no-fund

# نسخ بقية ملفات المشروع
COPY server ./server
COPY public ./public
COPY data ./data

# إنشاء مجلدات الرفع والمخرجات المؤقتة
RUN mkdir -p uploads outputs data && chown -R node:node /app

USER node

ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://localhost:3000/api/health || exit 1

CMD ["node", "server/index.js"]

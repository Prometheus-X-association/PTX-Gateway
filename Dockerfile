# Production image: build the Vite app, then serve only the static output.
# Source code, .git, .env and node_modules never reach the runtime image.

FROM node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .

# VITE_* values are public client config, inlined at build time.
# docker-compose passes them from .env (which is excluded from the context).
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_PUBLISHABLE_KEY
ARG VITE_SUPABASE_PROJECT_ID
ARG VITE_DESIGN_THEME_URL
RUN test -n "$VITE_SUPABASE_URL" && test -n "$VITE_SUPABASE_PUBLISHABLE_KEY" \
    || (echo "VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY build args are required" && exit 1)
RUN npm run build

FROM nginxinc/nginx-unprivileged:1.27-alpine AS runtime
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080

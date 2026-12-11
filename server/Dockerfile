# Missionmate API — container for Amazon ECS (Fargate, ARM64 / Graviton).
# Build from the REPOSITORY ROOT (the server runs the shared code in supabase/functions):
#   docker build -f server/Dockerfile -t missionmate-api .
ARG DENO_VERSION=2.9.6
FROM denoland/deno:${DENO_VERSION}

WORKDIR /app
COPY supabase/functions ./supabase/functions
COPY server ./server
WORKDIR /app/server

# Amazon RDS certificate bundle: the API checks the database server's certificate (DB_CA_FILE).
# Files downloaded by ADD are private to root, so make it readable for the "deno" user (and fail the
# build if it is not a real certificate bundle).
ADD https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem /app/server/certs/rds-global-bundle.pem
RUN chmod 0755 /app/server/certs && chmod 0644 /app/server/certs/rds-global-bundle.pem \
 && grep -q "BEGIN CERTIFICATE" /app/server/certs/rds-global-bundle.pem

# Download every dependency at build time (the running container needs no internet for code).
RUN deno cache --config deno.json main.ts scripts/migrate.ts scripts/add-super-admin.ts scripts/bootstrap-db.ts \
 && deno cache --config deno.json ../supabase/functions/*/index.ts

# Never run as root.
USER deno
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD ["deno", "eval", "const r = await fetch('http://127.0.0.1:8080/api/health', { headers: { host: Deno.env.get('HEALTH_HOST') || 'localhost' } }).catch(() => null); Deno.exit(r?.ok ? 0 : 1)"]

# Only what the server needs: network, its settings, and reading its own files.
CMD ["deno", "run", "--allow-net", "--allow-env", "--allow-read=/app", "--config", "deno.json", "main.ts"]

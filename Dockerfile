# syntax=docker/dockerfile:1

FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS client
WORKDIR /src
# npm needs every workspace manifest to check the lockfile, even though only the client is installed.
COPY package.json package-lock.json ./
COPY client/package.json client/
COPY tests/e2e/package.json tests/e2e/
COPY tests/fixtures/package.json tests/fixtures/
RUN npm ci --workspace client --no-audit --no-fund
COPY THIRD_PARTY_NOTICES.md ./
COPY client/ client/
RUN npm run bundle --workspace client

FROM --platform=$BUILDPLATFORM mcr.microsoft.com/dotnet/sdk:10.0 AS server
WORKDIR /src
# .editorconfig is part of the build: it exempts generated migrations from the code analysis rules.
COPY server/.editorconfig server/Directory.Build.props server/Directory.Packages.props ./
COPY server/src/PdfReviewWorkspace.Api/PdfReviewWorkspace.Api.csproj server/src/PdfReviewWorkspace.Api/packages.lock.json src/PdfReviewWorkspace.Api/
# CI looks for known vulnerabilities. Here, a new advisory would keep people from installing a released version.
RUN dotnet restore src/PdfReviewWorkspace.Api --locked-mode -p:NuGetAudit=false
COPY server/src/ src/
RUN dotnet publish src/PdfReviewWorkspace.Api --configuration Release --no-restore --output /app

FROM mcr.microsoft.com/dotnet/aspnet:10.0-alpine AS final
WORKDIR /app
COPY --from=server /app ./
COPY --from=client /src/client/dist ./wwwroot
COPY LICENSE THIRD_PARTY_NOTICES.md ./
RUN mkdir -p /data && chown app:app /data
# Diagnostics would open a debugger socket in /tmp, which a deployed server does not need.
ENV DOTNET_EnableDiagnostics=0 ASPNETCORE_HTTP_PORTS=8080 Storage__RootPath=/data Storage__KeysPath=/data/keys
USER app
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=4s --start-period=40s --start-interval=1s --retries=5 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/health/ready || exit 1
ENTRYPOINT ["dotnet", "PdfReviewWorkspace.Api.dll"]

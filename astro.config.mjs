import path from "node:path";
import { defineConfig } from "astro/config";
import node from "@astrojs/node";
import icon from "astro-icon";
import react from "@astrojs/react";
import tailwindcss from "@tailwindcss/vite";
import { loadEnv } from "vite";

// Single build-time switch for frontend auth provider (mirrors server/src/auth/resolver.ts).
// Explicit AUTH_PROVIDER wins; otherwise defaults to 'dev' when ENV=development and 'clerk' otherwise.
const mode = process.env.NODE_ENV || "development";
const fileEnv = loadEnv(mode, process.cwd(), "");
const rawProvider = (process.env.AUTH_PROVIDER ?? fileEnv.AUTH_PROVIDER ?? "").trim().toLowerCase();
const rawEnv = (process.env.ENV ?? fileEnv.ENV ?? "").trim();

const authProvider =
  rawProvider === "clerk" || rawProvider === "better-auth" || rawProvider === "dev"
    ? rawProvider
    : rawProvider
      ? (() => {
          throw new Error(
            `Unsupported AUTH_PROVIDER "${rawProvider}". Expected one of: clerk, better-auth, dev.`
          );
        })()
      : rawEnv === "development"
        ? "dev"
        : "clerk";

const integrations = [icon(), react()];
if (authProvider === "clerk") {
  const { default: clerk } = await import("@clerk/astro");
  integrations.unshift(clerk());
}

const authProviderDir = path.resolve(`./src/auth/providers/${authProvider}`);

export default defineConfig({
  integrations,
  adapter: node({ mode: "standalone" }),
  output: "server",
  vite: {
    define: {
      __LABREPO_AUTH_PROVIDER__: JSON.stringify(authProvider),
    },
    resolve: {
      alias: {
        "@auth/client-impl": path.join(authProviderDir, "client.ts"),
        "@auth/server-impl": path.join(authProviderDir, "server.ts"),
        "@auth/ui-sign-in": path.join(authProviderDir, "ui/SignInTrigger.astro"),
        "@auth/ui-sign-up": path.join(authProviderDir, "ui/SignUpTrigger.astro"),
        "@auth/ui-account-menu": path.join(authProviderDir, "ui/AccountMenu.astro"),
        "@auth/ui-modal": path.join(authProviderDir, "ui/AuthModal.astro"),
      },
    },
    server: {
      proxy: {
        "/api": {
          target: "http://localhost:3001",
          changeOrigin: true,
        },
        "/socket.io": {
          target: "http://localhost:3001",
          changeOrigin: true,
          ws: true,
        },
      },
    },
    plugins: [tailwindcss()],
    optimizeDeps: {
      include: ["react-markdown", "remark-gfm", "xlsx", "mammoth"],
    },
  },
});

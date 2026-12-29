import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifestVersion: 3,
  manifest: {
    name: 'Yakou (夜行) — Dạ Hành',
    short_name: 'Yakou',
    version: '0.2.0',
    description:
      'Từ điển tiếng Nhật cục bộ & dịch thuật lai cho người học Việt Nam (N5–N1). Local-first, BYOK, zero tracking.',
    permissions: ['storage', 'activeTab', 'scripting'],
    optional_host_permissions: [
      'https://generativelanguage.googleapis.com/*',
      'https://*/*',
      'http://*/*',
    ],
    icons: {
      16: 'icon/16.png',
      32: 'icon/32.png',
      48: 'icon/48.png',
      128: 'icon/128.png',
    },
    action: {
      default_title: 'Yakou (夜行)',
      default_icon: {
        16: 'icon/16.png',
        32: 'icon/32.png',
      },
    },
    content_security_policy: {
      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';",
    },
  },
});

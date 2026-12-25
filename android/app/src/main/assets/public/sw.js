/**
 * Copyright 2018 Google Inc. All Rights Reserved.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *     http://www.apache.org/licenses/LICENSE-2.0
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// If the loader is already loaded, just stop.
if (!self.define) {
  let registry = {};

  // Used for `eval` and `importScripts` where we can't get script URL by other means.
  // In both cases, it's safe to use a global var because those functions are synchronous.
  let nextDefineUri;

  const singleRequire = (uri, parentUri) => {
    uri = new URL(uri + ".js", parentUri).href;
    return registry[uri] || (
      
        new Promise(resolve => {
          if ("document" in self) {
            const script = document.createElement("script");
            script.src = uri;
            script.onload = resolve;
            document.head.appendChild(script);
          } else {
            nextDefineUri = uri;
            importScripts(uri);
            resolve();
          }
        })
      
      .then(() => {
        let promise = registry[uri];
        if (!promise) {
          throw new Error(`Module ${uri} didn’t register its module`);
        }
        return promise;
      })
    );
  };

  self.define = (depsNames, factory) => {
    const uri = nextDefineUri || ("document" in self ? document.currentScript.src : "") || location.href;
    if (registry[uri]) {
      // Module is already loading or loaded.
      return;
    }
    let exports = {};
    const require = depUri => singleRequire(depUri, uri);
    const specialDeps = {
      module: { uri },
      exports,
      require
    };
    registry[uri] = Promise.all(depsNames.map(
      depName => specialDeps[depName] || require(depName)
    )).then(deps => {
      factory(...deps);
      return exports;
    });
  };
}
define(['./workbox-43e44e5a'], (function (workbox) { 'use strict';

  self.skipWaiting();
  workbox.clientsClaim();
  /**
   * The precacheAndRoute() method efficiently caches and responds to
   * requests for URLs in the manifest.
   * See https://goo.gl/S9QRab
   */
  workbox.precacheAndRoute([{
    "url": "pwa-maskable-512x512.png",
    "revision": "38b818ec487974255b0b3ab43c0e0e60"
  }, {
    "url": "pwa-512x512.png",
    "revision": "744457c86b49ca6126626d2103efdc49"
  }, {
    "url": "pwa-192x192.png",
    "revision": "57663555dc119b65b67afc789ce36d2d"
  }, {
    "url": "jeenex-logo.png",
    "revision": "24af22d8480f8a28208eeb585f60d96c"
  }, {
    "url": "index.html",
    "revision": "30945d3c8b3b9f2fa604530df2aabe3b"
  }, {
    "url": "favicon.ico",
    "revision": "42e608fe988f3e3e1555c4989d6266f3"
  }, {
    "url": "favicon-32x32.png",
    "revision": "0953387f8059b0848ec9988a17a64ba7"
  }, {
    "url": "apple-touch-icon.png",
    "revision": "7c8116053dbf7babf4de33e2bfcc1aa5"
  }, {
    "url": "assets/workbox-window.prod.es5-Bd17z0YL.js",
    "revision": null
  }, {
    "url": "assets/index-Cwakj6Iv.js",
    "revision": null
  }, {
    "url": "assets/index-BRGh-XqT.css",
    "revision": null
  }, {
    "url": "apple-touch-icon.png",
    "revision": "7c8116053dbf7babf4de33e2bfcc1aa5"
  }, {
    "url": "favicon-32x32.png",
    "revision": "0953387f8059b0848ec9988a17a64ba7"
  }, {
    "url": "favicon.ico",
    "revision": "42e608fe988f3e3e1555c4989d6266f3"
  }, {
    "url": "jeenex-logo.png",
    "revision": "24af22d8480f8a28208eeb585f60d96c"
  }, {
    "url": "pwa-192x192.png",
    "revision": "57663555dc119b65b67afc789ce36d2d"
  }, {
    "url": "pwa-512x512.png",
    "revision": "744457c86b49ca6126626d2103efdc49"
  }, {
    "url": "pwa-maskable-512x512.png",
    "revision": "38b818ec487974255b0b3ab43c0e0e60"
  }, {
    "url": "manifest.webmanifest",
    "revision": "7db521a2b1be086d735fd9c85da30a70"
  }], {});
  workbox.cleanupOutdatedCaches();
  workbox.registerRoute(new workbox.NavigationRoute(workbox.createHandlerBoundToURL("index.html"), {
    denylist: [/^\/api\//]
  }));
  workbox.registerRoute(({
    url
  }) => url.pathname.startsWith("/api/") || url.hostname.includes("googleapis.com") || url.hostname.includes("firebaseio.com") || /\.(mp4|mov|webm|m3u8|ts)$/i.test(url.pathname), new workbox.NetworkOnly(), 'GET');
  workbox.registerRoute(/^https:\/\/fonts\.googleapis\.com\/.*/i, new workbox.CacheFirst({
    "cacheName": "google-fonts-cache",
    plugins: [new workbox.ExpirationPlugin({
      maxEntries: 10,
      maxAgeSeconds: 31536000
    }), new workbox.CacheableResponsePlugin({
      statuses: [0, 200]
    })]
  }), 'GET');
  workbox.registerRoute(/^https:\/\/fonts\.gstatic\.com\/.*/i, new workbox.CacheFirst({
    "cacheName": "gstatic-fonts-cache",
    plugins: [new workbox.ExpirationPlugin({
      maxEntries: 10,
      maxAgeSeconds: 31536000
    }), new workbox.CacheableResponsePlugin({
      statuses: [0, 200]
    })]
  }), 'GET');

}));

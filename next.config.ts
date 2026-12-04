import type { NextConfig } from "next";
import path from "path";
import transpileModules from "next-transpile-modules";

const withTM = transpileModules(["@xyflow/react"]);

const nextConfig: NextConfig = withTM({
  reactStrictMode: true,
  // Bundled (not left to Node at runtime) so the server-only alias in webpack() below applies.
  transpilePackages: ["server-only"],
  images: {
    unoptimized: true,
  },
  compiler: {
    styledComponents: true,
  },
  webpack: (config, { isServer }) => {
    config.resolve.alias = {
      ...config.resolve.alias,
      "@odigos/ui-kit": path.resolve(__dirname, "src/odigos-ui-kit"),
    };

    // `server-only` (src/db) resolves to its empty build only under the App Router's react-server
    // condition; give server bundles (pages/api included) the empty module. Importing it from client
    // code still fails the build (Next's own server-only check).
    if (isServer) {
      config.resolve.alias["server-only$"] = path.join(path.dirname(require.resolve("server-only")), "empty.js");
    }

    config.experiments = {
      asyncWebAssembly: true,
      layers: true,
    };

    if (!isServer) {
      const webpack = require("webpack");

      config.resolve.fallback = {
        ...config.resolve.fallback,
        buffer: require.resolve("buffer/"),
        crypto: false,
        process: require.resolve("process/browser"),
      };

      config.plugins.push(
        new webpack.NormalModuleReplacementPlugin(
          /^node:/,
          (resource: { request: string }) => {
            resource.request = resource.request.replace(/^node:/, "");
          },
        ),
        new webpack.ProvidePlugin({
          Buffer: ["buffer", "Buffer"],
          process: "process/browser",
        }),
      );
    }

    // Custom CSS loaders disable Next's built-in CSS support, so cover all needed paths here
    config.module.rules.push({
      test: /\.css$/,
      include: [
        /node_modules[\\/]@xyflow\/react/,
        path.resolve(__dirname, "src/odigos-ui-kit"),
      ],
      use: ["style-loader", "css-loader"],
    });

    // Tailwind (Console UI): the app's own global CSS goes through PostCSS
    config.module.rules.push({
      test: /\.css$/,
      include: [path.resolve(__dirname, "src/app")],
      use: [
        "style-loader",
        { loader: "css-loader", options: { importLoaders: 1 } },
        "postcss-loader",
      ],
    });

    return config;
  },
});

export default nextConfig;

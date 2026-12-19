# Frontend Performance Report

Measured on production `vite build` (`dist/`) served via `vite preview` proxied to `http://127.0.0.1:8080`:
- **Initial Entry JS (`index-*.js`)**: `301.23 kB` (`93.55 kB` gzip)
- **Initial CSS (`index-*.css`)**: `47.44 kB` (`11.80 kB` gzip)
- **Largest Contentful Paint (`LCP`)**: `1680 ms` (cold networkidle headless capture)
- **Cumulative Layout Shift (`CLS`)**: **`0`**
- **Memory Heap (11-route sweep)**: `20.9 MB` cold pass -> **`15.0 MB`** warm pass
- **DOM Budget**: `182–836` nodes across views (windowed `TanStack Virtual` tables)

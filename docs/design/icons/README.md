# 澄径图标母版

![澄径图标](../../images/app-icon.png)

图像通过内置 ImageGen 生成。以 [应用图标母版](./clearpath-master.png) 为主，保留 [单色菜单栏母版](./menubar-master.png) 的透明通道。两份源文件仅供维护，客户端使用已打包的资源。

应用图标由 Tauri CLI 的 `tauri icon` 命令生成。将 32、128、256 像素 PNG 和 ICO、ICNS 放入 `app/src-tauri/icons`，将 64 像素 PNG 用作 `tray-icon-win.png`。主窗口的 `app/public/brand-icon.png` 与文档的 `docs/images/app-icon.png` 使用同一张 256 像素 PNG。菜单栏模板单独使用 `tauri icon -p 44` 生成 `tray-icon.png`。macOS 依靠透明度呈现图形，Windows 在绘制时叠加健康角标。

## 应用图标生成提示词

> A singular final-production macOS desktop application icon for a professional network utility named Clearpath. Symmetric square canvas, one straight-on large rounded squircle app tile on pure transparent background. The tile nearly fills the square, no outside shadow, equal narrow margin. The symbol is an exquisite, extremely simple bold C-shaped looping path, drawn like a single wide bent ribbon with smoothly circular outer edges and one crisp diagonal fold at the lower left. Two well separated cut ends on the right, the inner space is wide and open, a natural hint of a forward arrow made from negative space, no additional arrow needed. Use two rich materials for the two faces of the fold: luminous translucent arctic mint tint near white across the top, opalescent vivid jade into lagoon teal across the bottom. Single coherent unique silhouette with calm proportions. Dark graphite ink blue satin enamel squircle tile, understated tactile bevel, a thin specular light at the top edge, delicate contact shadow of the emblem. Modern Japanese industrial design restraint, exact geometry with optical alignment. Strong legibility at 16 pixels. No texture noise, no peripheral objects, no text or type, no letters besides the C-shaped ribbon, no numerals, no lower layer stripe, no ring around it, no medical pulse, no generic network nodes or wireless sign, no foreground sparkle, no presentation frame, no watermark. 1024 by 1024 square asset, outside the squircle is fully transparent.

## 菜单栏模板生成提示词

> Create the monochrome macOS menu bar template version of this icon. Extract ONLY the C symbol in the center. Absolutely remove the navy square backdrop, bevel, shadow, texture, and all colors. One perfectly solid pure BLACK C-shaped thick curved ribbon silhouette with a single narrow transparent diagonal slit to separate the two parts at the lower-left fold. Exact same silhouette as the C in the reference, especially parallel horizontal terminals and pill-shaped ends. The slit should be 1/14 of the entire symbol in width to read at 16 px. Place this pure black C symbol centered by itself, quite large, filling 84 percent of the entire square canvas width. Everything else, including the background, slit and the inner C space, must be TRANSPARENT. No surrounding app square or badge whatsoever. No other objects, no grading, no gray, no mockup, no outline, no effects. Square PNG for a small monochrome status bar symbol.

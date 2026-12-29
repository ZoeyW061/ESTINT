# 填完才知道

按数字填色的网页小游戏。照片被拆成一百多格，颜色和边界都故意弄偏了，填到最后一格，原来的照片才会浮现出来。

**在线玩：https://zoeyw061.github.io/paint-to-reveal/**

![正在填色的画面](docs/play.jpg)

## 怎么玩

- 从调色盘上选一种颜料，点画上同号的格子，画笔会自己把那一格刷满。
- 一种颜色全部找齐后，调色盘上的那个坑就空了，并打上勾。
- 找不到时点“提示”，水波会圈出一格。提示不限次数。
- 滚轮或双指缩放，拖动平移。键盘 `←` `→` 换颜色，`H` 提示，`M` 静音。
- 画完可以重看整个过程，也可以把填色画或照片存成图片。
- “下一张”可以用自己的照片出题，并调整颜料数（10–20）、格子数（最多 150）和偏移程度。照片只在浏览器里处理，不会上传。
- 进度自动存在浏览器里，关掉网页再回来可以接着画。

## 为什么看不出画的是什么

`js/segment.js` 在归色之前动了四处手脚：

1. 用低频噪声把边界推歪。
2. 把画面撕成不规则的补丁，让补丁之间互换一部分平均色，轮廓因此断开。
3. 随机挑一些格子，换成相近的另一种颜色。
4. 颜料本身调亮、调偏色相，不用照片里的原色。

“偏移”滑杆控制前三处的强度。

## 本地运行

没有依赖，也不需要构建：

```sh
python3 -m http.server 8000
```

然后打开 http://localhost:8000 。直接双击 `index.html` 不行，浏览器不允许这样加载模块。

## 换掉示例照片

示例是预先算好的，所以打开就能画。要换成别的照片：

```sh
# 先把新照片存成 assets/example.jpg
magick assets/example.jpg -resize 960x960 -depth 8 /tmp/photo.ppm
node tools/bake.mjs /tmp/photo.ppm assets/example.json '{"seed":8,"drift":0.5}'
```

换一个 `seed` 就会得到另一种分法和配色。

## 文件

| 文件 | 内容 |
| --- | --- |
| `js/segment.js` | 照片变成填色题：偏移、归色、分格、描线 |
| `js/painter.js` | 画笔笔触、纸纹、照片浮现 |
| `js/palette.js` | 调色盘 |
| `js/sound.js` | 刷子声和拇指琴声，都是现场合成的 |
| `js/colors.js` | 颜色小工具 |
| `js/main.js` | 游戏流程、镜头、手势、存档 |

字体是[站酷快乐体](https://github.com/googlefonts/zcool-kuaile)和[霞鹜文楷](https://github.com/lxgw/LxgwWenKai)的子集，都使用 SIL Open Font License 1.1，许可证在 `assets/fonts/`。

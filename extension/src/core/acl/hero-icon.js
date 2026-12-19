/**
 * ACL 域切片 · 英雄/技能图标 dataURL 加载（core/acl/hero-icon.js）
 *
 * bundle 内 SpriteFrame（image/hero_icon/<n>、image/hero_skill/<n>）DOM 面板拿不到单帧：
 * 走游戏 LoadManager.loadSpriteFrame(path, cb)（回调第二参，fixPicPath 自动剥扩展名）转 dataURL 供 <img>。
 * 转换三路径：① DOM 源（texture.getHtmlElementObj → 2d canvas 按 rect 裁剪）——探针 v2 实证
 * cc 引擎把图集源图以 ImageBitmap 上传 GPU 后释放（drawImage 报 "The image source is detached"），
 * 此路径在真机恒不可用；② GL 帧缓冲回读（自建 FBO 绑该纹理 → readPixels → 按行翻转 →
 * putImageData → rect 裁剪）——桌面 Chrome（PNG/RGBA 纹理）可用，状态存取全程保存/恢复；
 * ③ 引擎离屏渲染回读（临时 Sprite 挂进场景 → cc.Camera 渲染进 RGBA RenderTexture →
 * readPixels）：Android WebView 按 SUPPORT_TEXTURE_FORMATS 走 .astc/.pkm 压缩纹理（引擎源码
 * `_parseExt` 实证），压缩纹理不能直接绑 FBO 回读（得到全透明/全黑），必须让 GPU 先解码渲染
 * 到 RGBA 目标再读——与游戏自身 ChangeColorUtil.captrueNode 同款引擎用法（真机黑图实证 20261208）。
 * 三条路径产物都过 trimCanvasToDataURL 内容校验：无内容像素（全透明/全背景）一律按失败回 ''，
 * 调用方保留名字首字占位，绝不用空图覆盖文字。
 * 真机探针实证（tools/hero-icon-probe2.devtools.js，20261121）：loadSpriteFrame err-first 双参
 * 回调 21ms 即拿到帧（CCClass[getRect] 在第二参），加载链路完全通，断点只在源图 detached。
 * 图集旋转帧（TexturePacker 打包时 90° 旋转，cc2.4 SpriteFrame._rotated）：城皮技能 castle_face_*
 * 多数为旋转帧，真机对照引擎离屏渲染实证（20261215）——块在 atlas 中占 rect.height × rect.width，
 * 裁剪后须逆时针 90° 复原，否则图标横躺且错位。①② 两路按此校正；③ 走引擎 Sprite 渲染天然正确。
 *
 * 缓存语义：path → dataURL（成功）/ ''（失败，落缓存——图标名不随会话变，重试无意义）/
 *   null（在途占位）。bundle 未就绪（loadManager() 未探到）不落失败缓存，下次 load 重探自愈。
 * 零发包、纯资源读；任何失败回调 ''，调用方回退文字徽章/首字占位。
 */
import { loadManager } from '../acl-engine.js';

/** @type {Object<string,string|null>} path → dataURL(''=失败) / null=在途占位 */
var cache = Object.create(null);
/** @type {Object<string,Function[]>} 在途回调队列 */
var waiters = Object.create(null);

/**
 * 收束一次加载：落/清缓存并放行全部在途回调（回调抛错吞掉，互不影响）。
 * @param {string} path bundle 资源路径
 * @param {string} url dataURL 或 ''（失败）
 * @param {boolean} keep false=不落缓存（bundle 未就绪，留待下次 load 重探）
 */
function settle(path, url, keep) {
  var ws = waiters[path];
  delete waiters[path];
  if (keep) cache[path] = url;
  else delete cache[path];
  if (ws) {
    for (var i = 0; i < ws.length; i++) {
      try {
        ws[i](url);
      } catch (e) {}
    }
  }
}

/**
 * 帧画布 → 边缘背景色 trim 后的 dataURL（dom/GL 两路共用）：图集帧 rect 常比实际画面大一圈，
 * 空隙可能是不透明白底（alpha 全满，纯 alpha-trim 裁不掉）也可能透明——帧四角采样估边缘背景色，
 * 内容 = 不透明且与背景色差超阈值的像素；bbox 小于整帧时二次裁剪到内容区。四角全透明退化为
 * 纯 alpha trim；全被判背景/getImageData 不可用（桩环境）时按原帧出图。
 */
function trimCanvasToDataURL(cv, w, h) {
  try {
    var cx = cv.getContext('2d');
    if (!cx) return '';
    var td = cx.getImageData(0, 0, w, h).data;
    var sr = 0,
      sg = 0,
      sb = 0,
      sn = 0;
    var cs = [0, (w - 1) * 4, (h - 1) * w * 4, ((h - 1) * w + w - 1) * 4];
    for (var ci = 0; ci < 4; ci++) {
      var co = cs[ci];
      if (td[co + 3] > 8) {
        sr += td[co];
        sg += td[co + 1];
        sb += td[co + 2];
        sn++;
      }
    }
    var minX = w,
      minY = h,
      maxX = -1,
      maxY = -1;
    for (var ty = 0; ty < h; ty++) {
      for (var tx = 0; tx < w; tx++) {
        var po = (ty * w + tx) * 4;
        if (td[po + 3] <= 8) continue; // 透明像素非内容
        if (sn > 0) {
          var dr = td[po] - sr / sn;
          var dg = td[po + 1] - sg / sn;
          var db = td[po + 2] - sb / sn;
          if (dr * dr + dg * dg + db * db <= 3600) continue; // 与边缘背景同色（≤60 欧氏）非内容
        }
        if (tx < minX) minX = tx;
        if (tx > maxX) maxX = tx;
        if (ty < minY) minY = ty;
        if (ty > maxY) maxY = ty;
      }
    }
    if (maxX >= 0 && (maxX - minX + 1 < w || maxY - minY + 1 < h)) {
      var bw = maxX - minX + 1;
      var bh = maxY - minY + 1;
      var cv3 = document.createElement('canvas');
      cv3.width = bw;
      cv3.height = bh;
      var cx3 = cv3.getContext('2d');
      if (cx3) {
        cx3.drawImage(cv, minX, minY, bw, bh, 0, 0, bw, bh);
        var u3 = cv3.toDataURL('image/png');
        if (u3.indexOf('data:image') === 0) return u3;
      }
    }
    // 扫描成功却找不到内容像素（全透明 / 整帧纯背景色）：压缩纹理直读、错帧等无效产物，
    // 按转换失败回 '' —— 否则空图会顶掉调用方的文字占位，表现为「黑圆圈」。
    if (maxX < 0) return '';
  } catch (e) {}
  var u = cv.toDataURL('image/png');
  return u.indexOf('data:image') === 0 ? u : '';
}

/**
 * 图集帧是否被打包旋转：cc2.4 `_calculateUV` 旋转分支实证——atlas 块宽 = rect.height、
 * 块高 = rect.width（_rotated / isRotated 均可判定，引擎改版任一在场即可）。
 * @param {object} sf SpriteFrame
 * @returns {boolean}
 */
function isRotatedFrame(sf) {
  try {
    if (typeof sf.isRotated === 'function') return !!sf.isRotated();
    return !!sf._rotated;
  } catch (e) {
    return false;
  }
}

/**
 * 把图集帧区域画进 W×H 画布：旋转帧取块（r.x, r.y, r.height, r.width）后逆时针 90° 复原，
 * 正立帧按 rect 直裁。src 可以是 atlas 画布或原图元素。
 * @param {CanvasRenderingContext2D} cx 目标 2d 上下文（画布尺寸 = 帧 rect 宽高）
 * @param {*} src 图源（canvas / img）
 * @param {{x:number,y:number,width:number,height:number}} r 帧 rect
 * @param {boolean} rot 是否旋转帧
 * @param {number} W 输出宽（rect.width）
 * @param {number} H 输出高（rect.height）
 */
function drawFrame(cx, src, r, rot, W, H) {
  if (rot) {
    cx.translate(0, H);
    cx.rotate(-Math.PI / 2);
    cx.drawImage(src, r.x, r.y, r.height, r.width, 0, 0, r.height, r.width);
  } else {
    cx.drawImage(src, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height);
  }
}

/**
 * ① DOM 源路径：texture.getHtmlElementObj → 离屏 canvas（帧 rect）→ dataURL。
 * 任一步失败回 ''（真机探针 v2：cc 把源图 close 成 detached ImageBitmap，此路径恒失败，
 * 保留作引擎改版回退与 node 桩测试路径）。
 */
function domFrameToDataURL(sf) {
  try {
    var r = sf.getRect();
    var tex = sf.getTexture();
    var el = tex && typeof tex.getHtmlElementObj === 'function' ? tex.getHtmlElementObj() : null;
    if (!el || !r || !(r.width > 0) || !(r.height > 0)) return '';
    var W = Math.ceil(r.width);
    var H = Math.ceil(r.height);
    var cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    var cx = cv.getContext('2d');
    if (!cx) return '';
    drawFrame(cx, el, r, isRotatedFrame(sf), W, H);
    return trimCanvasToDataURL(cv, W, H);
  } catch (e) {
    return ''; // detached ImageBitmap（真机常态）等：交 GL 回读
  }
}

/**
 * cc Texture2D 的 GL 句柄（探针 v3 实锤 cc 2.4 形态）：顶层无 _glID，真句柄在 _texture
 * （renderer 包装层）的 _glID；字段名漂移时对外层/包装层逐字段扫 WebGLTexture 实例兜底。
 */
function glTextureOf(tex) {
  if (!tex || typeof WebGLTexture === 'undefined') return null; // node 桩环境无 WebGLTexture 全局
  var wrap = null;
  try {
    wrap = tex._texture; // 2.4 renderer 包装层（探针 v3 glKeys 实锤）
  } catch (e) {}
  if (tex._glID instanceof WebGLTexture) return tex._glID;
  if (wrap && wrap._glID instanceof WebGLTexture) return wrap._glID;
  var scan = (obj) => {
    for (var k in obj) {
      try {
        if (obj[k] instanceof WebGLTexture) return obj[k];
      } catch (e) {}
    }
    return null;
  };
  return scan(tex) || (wrap ? scan(wrap) : null);
}

/** 图集尺寸：2.4 无 getPixelWidth（探针 v3 实锤 -1），走 .width/.height 属性链（顶层 → renderer 包装层） */
function texSize(tex) {
  var wrap = null;
  try {
    wrap = tex && tex._texture;
  } catch (e) {}
  var pick = (o, k) => {
    if (!o) return 0;
    if (typeof o[k] === 'number' && o[k] > 0) return o[k] | 0;
    if (typeof o['get' + k[0].toUpperCase() + k.slice(1)] === 'function') {
      var v = o['get' + k[0].toUpperCase() + k.slice(1)]();
      if (typeof v === 'number' && v > 0) return v | 0;
    }
    return 0;
  };
  return {
    w: pick(tex, 'width') || pick(wrap, 'width'),
    h: pick(tex, 'height') || pick(wrap, 'height'),
  };
}

/** 游戏 WebGL 上下文：多候选字段链（cc 2.x 渲染器/设备/导演持有的 _renderContext/_gl）+ 主 canvas getContext（webgl2 优先——webgl2 canvas 上 'webgl' 返回 null，反之亦然；同 canvas 同类型返回同一上下文） */
function gameGl() {
  try {
    var g = window.cc;
    var cand = [];
    if (g && g.game) {
      cand.push(g.game._renderContext);
      if (g.game.renderer) cand.push(g.game.renderer._renderContext);
      if (g.game.renderer && g.game.renderer.device) cand.push(g.game.renderer.device._gl);
    }
    if (g && g.director) cand.push(g.director._renderContext);
    for (var i = 0; i < cand.length; i++) {
      if (cand[i] && typeof cand[i].readPixels === 'function') return cand[i];
    }
  } catch (e) {}
  try {
    var cv = (window.cc && cc.game && cc.game.canvas) || document.querySelector('canvas');
    if (cv) {
      return (
        cv.getContext('webgl2') || cv.getContext('webgl') || cv.getContext('experimental-webgl')
      );
    }
  } catch (e) {}
  return null;
}

/**
 * ② GL 帧缓冲回读：自建 FBO 绑该纹理 → readPixels 整图集 → 按行翻转（readPixels 左下原点）→
 * putImageData → 按 frame rect 裁剪 → dataURL。全程保存/恢复 GL 状态（FRAMEBUFFER_BINDING /
 * TEXTURE_BINDING_2D / ACTIVE_TEXTURE / VIEWPORT / PACK_ALIGNMENT）不破坏引擎渲染。
 * @param {object} sf SpriteFrame
 * @returns {string} dataURL；任何失败回 ''
 */
function glFrameToDataURL(sf) {
  var tex;
  try {
    tex = sf.getTexture();
  } catch (e) {
    return '';
  }
  var handle = glTextureOf(tex);
  if (!handle) return '';
  var size = texSize(tex);
  var w = size.w;
  var h = size.h;
  if (!(w > 0) || !(h > 0) || w * h > 16 * 1024 * 1024) return ''; // 超大图集保护
  var gl = gameGl();
  if (!gl) return '';
  var fbo = null;
  var prevFbo = null;
  var prevTex = null;
  var prevActive = null;
  var prevVp = null;
  var prevPack = null;
  var done = false;
  try {
    prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D);
    prevActive = gl.getParameter(gl.ACTIVE_TEXTURE);
    prevVp = gl.getParameter(gl.VIEWPORT);
    try {
      prevPack = gl.getParameter(gl.PACK_ALIGNMENT);
    } catch (e) {}
    fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, handle);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, handle, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) {
      gl.viewport(0, 0, w, h);
      try {
        gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
      } catch (e) {}
      var buf = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      done = true;
    }
  } catch (e) {
    done = false;
  }
  // 无论成败先恢复引擎状态
  try {
    gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
    if (prevActive != null) gl.activeTexture(prevActive);
    if (prevTex != null) gl.bindTexture(gl.TEXTURE_2D, prevTex);
    if (prevVp) gl.viewport(prevVp[0], prevVp[1], prevVp[2], prevVp[3]);
    if (prevPack != null) gl.pixelStorei(gl.PACK_ALIGNMENT, prevPack);
    if (fbo) gl.deleteFramebuffer(fbo);
  } catch (e) {}
  if (!done) return '';
  // buf → ImageData：flipY=false 时 GPU 纹理 v=0 行 = 上传数据首行 = CPU 顶行，buf 第 0 行
  // （readPixels 左下原点）即顶行，直写即可；flipY=true 时已反相，需按行翻转（探针 v4 实样定案）。
  // flipY 的权威字段是 Texture2D._flipY（引擎上传参数实证），ImageBitmap.flipY 仅作兜底。
  var flipY = false;
  try {
    flipY = tex._flipY === true || !!(tex._image && tex._image.flipY);
  } catch (e) {}
  try {
    var r = sf.getRect();
    if (!r || !(r.width > 0) || !(r.height > 0)) return '';
    var cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    var cx = cv.getContext('2d');
    if (!cx) return '';
    var img = cx.createImageData(w, h);
    var row = w * 4;
    if (flipY) {
      for (var y = 0; y < h; y++) {
        var src = (h - 1 - y) * row;
        img.data.set(buf.subarray(src, src + row), y * row);
      }
    } else {
      img.data.set(buf);
    }
    cx.putImageData(img, 0, 0);
    var W = Math.ceil(r.width);
    var H = Math.ceil(r.height);
    var cv2 = document.createElement('canvas');
    cv2.width = W;
    cv2.height = H;
    var cx2 = cv2.getContext('2d');
    if (!cx2) return '';
    drawFrame(cx2, cv, r, isRotatedFrame(sf), W, H);
    return trimCanvasToDataURL(cv2, W, H);
  } catch (e) {
    return '';
  }
}

/** SpriteFrame → dataURL：DOM 源 → GL 直读（桌面 PNG）→ 引擎离屏渲染回读（移动端压缩纹理） */
function frameToDataURL(sf) {
  var u = domFrameToDataURL(sf);
  if (u) return u;
  u = glFrameToDataURL(sf);
  if (u) return u;
  return renderFrameToDataURL(sf);
}

/**
 * ③ 引擎离屏渲染回读：临时把 SpriteFrame 画进一枚 1:1 的 RGBA RenderTexture，再整图回读。
 * 移动端纹理是 ASTC/PKM 压缩格式（引擎 `_parseExt` 按 SUPPORT_TEXTURE_FORMATS 选变体），
 * 压缩纹理不能直接绑 FBO 直读（实测得全透明/全黑）；先让 GPU 解码渲染到 RGBA 目标即可绕开。
 * 用法对齐游戏自身 ChangeColorUtil.captrueNode：临时节点挂进场景 → Camera 手动 render → 销毁。
 * @param {object} sf SpriteFrame
 * @returns {string} dataURL；引擎 API 缺失/任何失败回 ''
 */
function renderFrameToDataURL(sf) {
  var cc = window.cc;
  if (!cc || !cc.RenderTexture || !cc.Camera || !cc.Sprite || !cc.Node || !cc.director) return '';
  var scene = null;
  try {
    scene = typeof cc.director.getScene === 'function' ? cc.director.getScene() : null;
  } catch (e) {}
  if (!scene) return '';
  var r;
  try {
    r = sf.getRect();
  } catch (e) {
    return '';
  }
  var w = Math.ceil(r.width);
  var h = Math.ceil(r.height);
  if (!(w > 0) || !(h > 0) || w * h > 2048 * 2048) return '';
  var rt = null;
  var holder = null;
  var camNode = null;
  try {
    rt = new cc.RenderTexture();
    rt.initWithSize(w, h);
    holder = new cc.Node('PocketccIconCapture');
    var spr = holder.addComponent(cc.Sprite);
    spr.sizeMode = cc.Sprite.SizeMode.CUSTOM;
    spr.trim = false;
    spr.spriteFrame = sf;
    holder.setContentSize(w, h);
    scene.addChild(holder);
    camNode = new cc.Node('PocketccIconCam');
    scene.addChild(camNode);
    var cam = camNode.addComponent(cc.Camera);
    cam.cullingMask = 0xffffffff;
    if (cc.Camera.ClearFlags && cc.Camera.ClearFlags.COLOR) {
      cam.clearFlags = cc.Camera.ClearFlags.COLOR; // 只要颜色清屏（RT 无深度/模版附件）
    }
    if (cc.color) cam.backgroundColor = cc.color(0, 0, 0, 0); // 透明底
    cam.targetTexture = rt;
    // 默认 ortho 覆盖整屏（visibleRect.height），按图高放大到 1:1：orthoHeight = visH/2/zoom = h/2，
    // 水平向由 RT 宽高比对称收敛，图标恰好铺满
    var visH = (cc.visibleRect && cc.visibleRect.height) || 0;
    if (!(visH > 0)) visH = cc.game.canvas.height / cc.view._scaleY || 0;
    cam.zoomRatio = visH > 0 ? visH / h : 1;
    cam.render(holder); // 同步离屏一帧（同帧内销毁，主循环无感知）
    cam.enabled = false;
    holder.active = false;
    camNode.active = false;
    var buf = new Uint8Array(w * h * 4);
    rt.readPixels(buf, 0, 0, w, h);
    // 还回默认帧缓冲（camera.render 把 gfx 设备停在 RT 上；不还则销毁 RT 后设备持陈旧句柄）
    try {
      if (cc.renderer && cc.renderer.device) cc.renderer.device.setFrameBuffer(null);
    } catch (e) {}
    var cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    var cx = cv.getContext('2d');
    if (!cx) return '';
    var img = cx.createImageData(w, h);
    var row = w * 4;
    for (var y = 0; y < h; y++) {
      var src = (h - 1 - y) * row; // readPixels 左下原点 → 翻转成自上而下
      img.data.set(buf.subarray(src, src + row), y * row);
    }
    // 2D sprite 正常混合落盘是预乘 alpha，需还原直通 alpha 再交 canvas（否则半透明边缘发黑）
    for (var p = 0; p < img.data.length; p += 4) {
      var a = img.data[p + 3];
      if (a > 0 && a < 255) {
        var k = 255 / a;
        img.data[p] = Math.min(255, img.data[p] * k);
        img.data[p + 1] = Math.min(255, img.data[p + 1] * k);
        img.data[p + 2] = Math.min(255, img.data[p + 2] * k);
      }
    }
    cx.putImageData(img, 0, 0);
    return trimCanvasToDataURL(cv, w, h);
  } catch (e) {
    return '';
  } finally {
    try {
      if (holder && holder.isValid) {
        holder.active = false;
        holder.destroy();
      }
    } catch (e) {}
    try {
      if (camNode && camNode.isValid) {
        camNode.active = false;
        camNode.destroy();
      }
    } catch (e) {}
    try {
      if (rt && rt.isValid) rt.destroy();
    } catch (e) {}
  }
}

export const heroIcon = {
  /**
   * 英雄头像 bundle 路径（HeroData 上是 Icon getter，探针实证返回 image/hero_icon/ 完整路径、
   * 地区变体已在 getter 内处理；hero_icon 是 bond UI 数据对象的字段非 HeroData，仅作兼误兜底）。
   * @param {object|null} h HeroData
   * @returns {string}
   */
  heroPath(h) {
    try {
      var p = h && (h.Icon || h.hero_icon);
      return typeof p === 'string' ? p : '';
    } catch (e) {
      return '';
    }
  },

  /**
   * 技能图标 bundle 路径：hero_skill.skill_icon 是裸名 → 拼 image/hero_skill/ 前缀（探针实证）。
   * @param {string} rawIcon 表行 skill_icon 原值
   * @returns {string}
   */
  skillPath(rawIcon) {
    var v = String(rawIcon == null ? '' : rawIcon).trim();
    return v ? 'image/hero_skill/' + v : '';
  },

  /**
   * 同步取缓存：已就绪回 dataURL（''=已失败），在途/未开始回 null。
   * @param {string} path bundle 资源路径
   * @returns {string|null}
   */
  cached(path) {
    var p = String(path == null ? '' : path);
    return p && Object.prototype.hasOwnProperty.call(cache, p) ? cache[p] : null;
  },

  /**
   * 异步加载（fire-and-forget）：完成/失败回调 onReady(dataURL)；失败/不可加载回 ''。
   * 在途重入只挂回调不重复加载；bundle 未就绪本次回调 '' 且不落缓存（下次 load 自愈重探）。
   * @param {string} path bundle 资源路径
   * @param {(url:string)=>void} onReady
   * @param {{retry?:boolean}} [opt] retry=true：失败（含转 dataURL 失败）不落终态缓存，
   *   调用方可反复补试——用于资源包晚就绪场景（如未进过机库时的机甲图标）
   */
  load(path, onReady, opt) {
    var p = String(path == null ? '' : path);
    if (!p || typeof onReady !== 'function') return;
    var keepFail = !(opt && opt.retry);
    if (waiters[p]) {
      waiters[p].push(onReady); // 在途：只挂回调
      return;
    }
    if (Object.prototype.hasOwnProperty.call(cache, p)) {
      onReady(cache[p]); // 已终态（成功 dataURL / 失败 ''）直接放行
      return;
    }
    cache[p] = null; // 占位在途（finish 时被终态覆写）
    waiters[p] = [onReady];
    var L = loadManager();
    if (!L) {
      settle(p, '', false); // bundle 未就绪：不落失败缓存，下次 load 重探
      return;
    }
    try {
      // 游戏收口 doCallbackResource 是 err-first 双参：失败 o(err,null) / 成功 o(null,asset)
      // （LoadManager 源码实锤）；特征兜底防形态漂移——谁有 getRect 谁是帧
      L.loadSpriteFrame(p, function (err, sf) {
        var frame =
          sf && typeof sf.getRect === 'function'
            ? sf
            : err && typeof err.getRect === 'function'
              ? err
              : null;
        var url = frame ? frameToDataURL(frame) : '';
        settle(p, url, url ? true : keepFail);
      });
    } catch (e) {
      settle(p, '', keepFail); // 收口本身抛错：默认落缓存，retry 调用方留待补试
    }
  },
};

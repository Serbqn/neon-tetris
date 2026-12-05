
(function () {
  // ---------------- game constants ----------------
  var COLS = 10, ROWS = 20;
  // candy toy palette (I, J, L, O, S, T, Z + white)
  var COLORS = [0x4da3ff, 0xff8c2e, 0xff4d5e, 0xff5ea8, 0x58c94f, 0xa56bff, 0x35d0c5, 0xffffff]; // yellow 0xffd636 dropped: it vanished on white/light backgrounds
  var WHITE = 7;
  var SHAPES = {
    I: { size: 4, cells: [[0,1],[1,1],[2,1],[3,1]], color: 0 },
    J: { size: 3, cells: [[0,0],[0,1],[1,1],[2,1]], color: 1 },
    L: { size: 3, cells: [[2,0],[0,1],[1,1],[2,1]], color: 2 },
    O: { size: 2, cells: [[0,0],[1,0],[0,1],[1,1]], color: 3 },
    S: { size: 3, cells: [[1,0],[2,0],[0,1],[1,1]], color: 4 },
    T: { size: 3, cells: [[1,0],[0,1],[1,1],[2,1]], color: 5 },
    Z: { size: 3, cells: [[0,0],[1,0],[1,1],[2,1]], color: 6 }
  };
  var TYPES = Object.keys(SHAPES);

  // ---------------- state ----------------
  var board, cur, nextType = null, bag = [], queue = [];
  var score = 0, lines = 0, level = 1;
  var state = 'start'; // start | playing | paused | over
  var clearing = null; // { rows:[], t:0 }
  var gravityT = 0;
  // A grounded piece used to wait up to a WHOLE gravity tick (up to 800ms)
  // for the next stepDown() to lock it — that dead gap read as "the game
  // froze, the piece is stuck and not falling". Now it locks after a short,
  // predictable delay; successful moves/rotations reset it (capped, so the
  // piece can't be stalled forever by sliding side to side).
  var LOCK_DELAY_MS = 300, lockT = 0, lockResets = 0;

  // ---------------- three.js: main scene ----------------
  var scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0e1330); // dark night sky

  var camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 0.1, 200);
  // Dead-center, level camera: NO side offset, NO sway — the board is seen
  // perfectly straight-on. The 3D feel comes from the scene's depth (walls
  // and floor receding into the screen, perspective grid, fog, dust) instead
  // of a skewed viewing angle.
  var camBase = new THREE.Vector3(0, 10.2, 26);
  camera.position.copy(camBase);
  camera.lookAt(0, 9.0, 0); // aim slightly low: leaves room at the bottom for the keys hint bar
  scene.fog = new THREE.Fog(0x0e1330, 40, 85); // distance fades into the dark: airy depth cue

  // MSAA is always on now, so cap the ratio a touch below 2x: the multisampled
  // buffer scales with resolution, and 1.75x + AA looks ~as sharp as 2x no-AA
  // for a fraction of the fill cost
  var pixelBase = Math.min(devicePixelRatio, 1.75);
  // MSAA always on: crisp block edges at any pixel density (without it the
  // board edges shimmered/trembled on 2x screens while the next-piece panel,
  // which has its own antialias:true renderer, stayed clean)
  var renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  var resScale = 1; // adaptive resolution: lowered automatically on slow GPUs
  renderer.setPixelRatio(pixelBase);
  renderer.setSize(innerWidth, innerHeight);
  document.getElementById('game').appendChild(renderer.domElement);

  // sunny toy-render lighting: strong soft ambient + one key light + cool fill
  scene.add(new THREE.AmbientLight(0xffffff, 1.0));
  var dir = new THREE.DirectionalLight(0xffffff, 0.7);
  dir.position.set(6, 14, 10);
  scene.add(dir);
  var dir2 = new THREE.DirectionalLight(0xbfe3ff, 0.3);
  dir2.position.set(-8, 4, 6);
  scene.add(dir2);

  // Everything hangs off one static group. The gyro tilt/sway layer was
  // REMOVED by request: tilting the phone must never move the board.
  var world = new THREE.Group();
  scene.add(world);
  var staticG = new THREE.Group();
  world.add(staticG);

  // back panel
  var back = new THREE.Mesh(
    new THREE.PlaneGeometry(COLS, ROWS),
    new THREE.MeshLambertMaterial({ color: 0x1b2447 }) // dark navy back panel: candy blocks pop against it
  );
  back.position.set(0, ROWS / 2, -0.9);
  staticG.add(back);

  // grid lines on the back panel
  (function () {
    var pts = [];
    for (var x = -COLS / 2; x <= COLS / 2; x++) pts.push(x, 0, 0, x, ROWS, 0);
    for (var y = 0; y <= ROWS; y++) pts.push(-COLS / 2, y, 0, COLS / 2, y, 0);
    var g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    var lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x4a5a94, transparent: true, opacity: 0.5 }));
    lines.position.z = -0.88;
    staticG.add(lines);
  })();

  // floor + glass side walls that recede INTO the screen (like a corridor):
  // this is what gives the straight-on view its sense of 3D depth
  var floor = new THREE.Mesh(
    roundedBoxGeo(COLS + 2.4, 1, 6, 0.3, 0.08), // soft rounded edges on the platform too
    new THREE.MeshLambertMaterial({ color: 0x2a3a78 })
  );
  // top at y=0 (flush with cube bottoms); front face kept just behind the
  // cubes' front faces (z=0.45 vs 0.47) so it never occludes the bottom row
  floor.position.set(0, -0.5, -2.55);
  staticG.add(floor);

  // receding grid on the floor: the lines converge toward the back wall,
  // which reads as perspective depth even though the camera never moves
  (function () {
    var pts = [], hw = (COLS + 2.4) / 2;
    for (var x = -hw; x <= hw + 0.01; x += 1) pts.push(x, 0.012, 0.4, x, 0.012, -5.5);
    for (var z = 0.4; z >= -5.5; z -= 0.8) pts.push(-hw, 0.012, z, hw, 0.012, z);
    var g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    staticG.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x8fa8ff, transparent: true, opacity: 0.22 })));
  })();

  // warm strip along the floor's front edge (sits below y=0, never covers cubes)
  var strip = new THREE.Mesh(
    roundedBoxGeo(COLS + 2.4, 0.12, 0.12, 0.05, 0.03),
    new THREE.MeshLambertMaterial({ color: 0xffd636, emissive: 0xffd636, emissiveIntensity: 0.55 })
  );
  strip.position.set(0, -0.06, 0.47);
  staticG.add(strip);

  [-1, 1].forEach(function (s) {
    var wall = new THREE.Mesh(
      new THREE.BoxGeometry(0.7, ROWS + 1.4, 6),
      new THREE.MeshLambertMaterial({ color: 0x8fa8ff, transparent: true, opacity: 0.10 })
    );
    wall.position.set(s * (COLS / 2 + 0.36), ROWS / 2 + 0.2, -2.55);
    staticG.add(wall);
    // vertical light lines running back along each wall's inner face
    var wpts = [];
    [4, 10, 16].forEach(function (wy) { wpts.push(s * 5.0, wy, 0.4, s * 5.0, wy, -5.5); });
    var wg = new THREE.BufferGeometry();
    wg.setAttribute('position', new THREE.Float32BufferAttribute(wpts, 3));
    staticG.add(new THREE.LineSegments(wg, new THREE.LineBasicMaterial({ color: 0x8fa8ff, transparent: true, opacity: 0.22 })));
  });

  // slow-drifting dust far behind the board: adds life and depth (1 draw call)
  var dust = (function () {
    var N = 110, pos = new Float32Array(N * 3);
    for (var i = 0; i < N; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 28;
      pos[i * 3 + 1] = Math.random() * 26 - 3;
      pos[i * 3 + 2] = -6 - Math.random() * 14;
    }
    var g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    var p = new THREE.Points(g, new THREE.PointsMaterial({
      color: 0xdfe6ff, size: 0.11, transparent: true, opacity: 0.55,
      blending: THREE.AdditiveBlending, depthWrite: false
    }));
    scene.add(p);
    return p;
  })();

  // dynamic layer (board cells + active piece + ghost)
  var dyn = new THREE.Group();
  world.add(dyn);

  // Rounded boxes with a real bevel: crisp corners, clean silhouette.
  function roundedBoxGeo(w, h, d, radius, bevel) {
    var hw = w / 2, hh = h / 2, r = Math.min(radius, hw, hh);
    var shape = new THREE.Shape();
    shape.moveTo(-hw + r, -hh);
    shape.lineTo(hw - r, -hh);
    shape.quadraticCurveTo(hw, -hh, hw, -hh + r);
    shape.lineTo(hw, hh - r);
    shape.quadraticCurveTo(hw, hh, hw - r, hh);
    shape.lineTo(-hw + r, hh);
    shape.quadraticCurveTo(-hw, hh, -hw, hh - r);
    shape.lineTo(-hw, -hh + r);
    shape.quadraticCurveTo(-hw, -hh, -hw + r, -hh);
    var geo = new THREE.ExtrudeGeometry(shape, {
      depth: d - bevel * 2, bevelEnabled: true,
      bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 6
    });
    geo.center();
    return geo;
  }
  function roundedRectPath(half, r, Ctor) {
    var s = half;
    var p = new (Ctor || THREE.Path)();
    p.moveTo(-s + r, -s);
    p.lineTo(s - r, -s);
    p.quadraticCurveTo(s, -s, s, -s + r);
    p.lineTo(s, s - r);
    p.quadraticCurveTo(s, s, s - r, s);
    p.lineTo(-s + r, s);
    p.quadraticCurveTo(-s, s, -s, s - r);
    p.lineTo(-s, -s + r);
    p.quadraticCurveTo(-s, -s, -s + r, -s);
    return p;
  }
  // pillow-toy cubes: fat corner radius + big bevel = glossy plastic bricks.
  // 0.87 + 2x0.06 bevel = 0.99 total, so neighbouring cells keep a hair-thin seam
  var boxGeo = roundedBoxGeo(0.87, 0.87, 0.87, 0.24, 0.06);
  var matCache = {};
  function cubeMat(colorIdx, ghost) {
    var key = colorIdx + (ghost ? 'g' : '');
    if (!matCache[key]) {
      matCache[key] = new THREE.MeshPhongMaterial({
        color: COLORS[colorIdx],
        emissive: COLORS[colorIdx],
        emissiveIntensity: ghost ? 0.02 : 0.06,
        specular: 0x999999,
        shininess: 55,
        transparent: !!ghost,
        opacity: ghost ? 0.18 : 1
      });
    }
    return matCache[key];
  }

  // --- Instanced rendering -------------------------------------------------
  // Previously every cube was its own Mesh + LineSegments (~400 draw calls
  // per frame). Now the whole board is only 3 draw calls: one instanced mesh
  // for solid cubes, one for the ghost, and one merged batch for the outlines.
  var MAX_INST = 232; // board (10x20) + active piece + ghost + margin
  var solidN = 0, ghostN = 0;

  var COLOR_RGB = COLORS.map(function (hex) {
    var c = new THREE.Color(hex);
    return [c.r, c.g, c.b];
  });

  function makeInstanced(mat, geo) {
    var im = new THREE.InstancedMesh(geo, mat, MAX_INST);
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    im.setColorAt(0, new THREE.Color(0xffffff)); // creates the instanceColor buffer
    im.instanceColor.setUsage(THREE.DynamicDrawUsage);
    im.frustumCulled = false;
    im.count = 0;
    var a = im.instanceMatrix.array; // unit scale; translation written per frame
    for (var i = 0; i < MAX_INST; i++) { var o = i * 16; a[o] = 1; a[o + 5] = 1; a[o + 10] = 1; a[o + 15] = 1; }
    dyn.add(im);
    return im;
  }

  var solidInst = makeInstanced(new THREE.MeshLambertMaterial({}), boxGeo);
  var ghostInst = makeInstanced(new THREE.MeshLambertMaterial({
    transparent: true, opacity: 0.5, emissive: 0xffffff, emissiveIntensity: 0.12, depthWrite: false
  }), boxGeo);

  // No sticker outline at all: the crispness comes from the geometry
  // (tight chamfer + specular) and the thin dark seam between cubes.

  // ---------------- line-clear: pop-and-spin + spark burst ----------------
  var CLEAR_MS = 430; // how long a row's pop-and-spin takes
  var _bm = new THREE.Matrix4();
  var _bs = new THREE.Vector3();

  var BURST_MAX = 1200;
  var burstGeo = new THREE.BufferGeometry();
  var burstPos = new Float32Array(BURST_MAX * 3);
  var burstCol = new Float32Array(BURST_MAX * 3);
  burstGeo.setAttribute('position', new THREE.BufferAttribute(burstPos, 3));
  burstGeo.setAttribute('color', new THREE.BufferAttribute(burstCol, 3));
  var burstPts = new THREE.Points(burstGeo, new THREE.PointsMaterial({
    size: 0.16, vertexColors: true, transparent: true,
    blending: THREE.AdditiveBlending, depthWrite: false
  }));
  burstPts.frustumCulled = false;
  scene.add(burstPts);
  var burstVel = new Float32Array(BURST_MAX * 3);
  var burstLife = new Float32Array(BURST_MAX);
  var burstMax = new Float32Array(BURST_MAX);
  var burstRGB = new Float32Array(BURST_MAX * 3);
  var burstHead = 0;
  var burstActive = 0;

  function spawnBurst(rows) {
    for (var k = 0; k < rows.length; k++) {
      var r = rows[k];
      var y = ROWS - 0.5 - r;
      for (var c = 0; c < COLS; c++) {
        var x = c - (COLS - 1) / 2;
        for (var p = 0; p < 9; p++) {
          var i = burstHead; burstHead = (burstHead + 1) % BURST_MAX;
          var o3 = i * 3;
          burstPos[o3] = x + (Math.random() - 0.5) * 0.6;
          burstPos[o3 + 1] = y + (Math.random() - 0.5) * 0.6;
          burstPos[o3 + 2] = 0.3 + Math.random() * 0.4;
          var ang = Math.random() * Math.PI * 2;
          var sp = 2.2 + Math.random() * 3.4;
          burstVel[o3] = Math.cos(ang) * sp;
          burstVel[o3 + 1] = Math.abs(Math.sin(ang)) * sp * 0.9 + 2.2;
          burstVel[o3 + 2] = (Math.random() - 0.3) * 2.4;
          var rgb = COLOR_RGB[board[r][c] === null ? WHITE : board[r][c]];
          burstRGB[o3] = rgb[0]; burstRGB[o3 + 1] = rgb[1]; burstRGB[o3 + 2] = rgb[2];
          burstLife[i] = burstMax[i] = 0.55 + Math.random() * 0.35;
          burstActive++;
        }
      }
    }
  }

  function updateBurst(dt) {
    if (!burstActive) return;
    var grav = 9.5, alive = 0;
    for (var i = 0; i < BURST_MAX; i++) {
      if (burstLife[i] <= 0) continue;
      burstLife[i] -= dt;
      var o3 = i * 3;
      if (burstLife[i] <= 0) {
        burstCol[o3] = burstCol[o3 + 1] = burstCol[o3 + 2] = 0; // additive: black = invisible
        continue;
      }
      alive++;
      burstVel[o3 + 1] -= grav * dt;
      burstPos[o3] += burstVel[o3] * dt;
      burstPos[o3 + 1] += burstVel[o3 + 1] * dt;
      burstPos[o3 + 2] += burstVel[o3 + 2] * dt;
      var f = burstLife[i] / burstMax[i];
      f = f * f; // quick fade-out
      burstCol[o3] = burstRGB[o3] * f;
      burstCol[o3 + 1] = burstRGB[o3 + 1] * f;
      burstCol[o3 + 2] = burstRGB[o3 + 2] * f;
    }
    burstActive = alive;
    burstGeo.attributes.position.needsUpdate = true;
    burstGeo.attributes.color.needsUpdate = true;
  }

  function addCube(col, row, colorIdx, ghost, anim) {
    // +0.5: cell centers sit inside grid squares, so the bottom row rests
    // exactly on the floor top (y=0) instead of sinking halfway into it
    var x = col - (COLS - 1) / 2, y = ROWS - 0.5 - row;
    var rgb = COLOR_RGB[colorIdx];
    var i, o;
    if (ghost) {
      i = ghostN++;
      o = i * 16;
      var gm = ghostInst.instanceMatrix.array;
      gm[o + 12] = x; gm[o + 13] = y;
      var gc = ghostInst.instanceColor.array, g3 = i * 3;
      gc[g3] = rgb[0]; gc[g3 + 1] = rgb[1]; gc[g3 + 2] = rgb[2];
    } else {
      i = solidN++;
      o = i * 16;
      var sm = solidInst.instanceMatrix.array;
      if (anim) {
        // pop-and-spin cell: full matrix with scale + z-rotation
        _bm.makeRotationZ(anim.rot);
        _bm.scale(_bs.set(anim.s, anim.s, anim.s));
        _bm.setPosition(x, y, 0);
      } else {
        _bm.makeScale(1, 1, 1);
        _bm.setPosition(x, y, 0);
      }
      sm.set(_bm.elements, o);
      var sc = solidInst.instanceColor.array, s3 = i * 3;
      sc[s3] = rgb[0]; sc[s3 + 1] = rgb[1]; sc[s3 + 2] = rgb[2];
    }
  }

  // ---------------- three.js: next-piece preview ----------------
  var nextCanvas = document.getElementById('next');
  var nextRenderer = new THREE.WebGLRenderer({ canvas: nextCanvas, antialias: true, alpha: true });
  nextRenderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  nextRenderer.setSize(150, 150, false);
  var nextScene = new THREE.Scene();
  var nextCam = new THREE.PerspectiveCamera(38, 1, 0.1, 50);
  nextCam.position.set(0, 0, 7.2);
  nextScene.add(new THREE.AmbientLight(0xffffff, 0.9));
  var nd = new THREE.DirectionalLight(0xffffff, 0.7);
  nd.position.set(3, 5, 6);
  nextScene.add(nd);
  var nextGroup = new THREE.Group();
  nextScene.add(nextGroup);

  function renderNext(type) {
    while (nextGroup.children.length) nextGroup.remove(nextGroup.children[0]);
    if (!type) return;
    var def = SHAPES[type];
    if (!def) return; // defensive: never read .cells of a missing shape
    var xs = def.cells.map(function (c) { return c[0]; });
    var ys = def.cells.map(function (c) { return c[1]; });
    var ox = -(Math.min.apply(null, xs) + Math.max.apply(null, xs)) / 2;
    var oy = -(Math.min.apply(null, ys) + Math.max.apply(null, ys)) / 2;
    def.cells.forEach(function (c) {
      var m = new THREE.Mesh(boxGeo, cubeMat(def.color, false));
      m.position.set(c[0] + ox, -(c[1] + oy), 0);
      m.scale.setScalar(0.92);
      nextGroup.add(m);
    });
  }

  // ---------------- sound ----------------
  var audioCtx = null;
  function sfx(freq, dur, type, vol, when) {
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      var t = audioCtx.currentTime + (when || 0);
      var o = audioCtx.createOscillator();
      var g = audioCtx.createGain();
      o.type = type || 'square';
      o.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(vol || 0.06, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(audioCtx.destination);
      o.start(t); o.stop(t + dur + 0.02);
    } catch (e) { /* no audio */ }
  }

  // ---------------- game logic ----------------
  function newBag() {
    var b = TYPES.slice();
    for (var i = b.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = b[i]; b[i] = b[j]; b[j] = t;
    }
    return b;
  }
  function takeFromQueue() {
    while (queue.length < 3) queue = queue.concat(newBag());
    return queue.shift();
  }

  function rotOnce(cells, size) {
    return cells.map(function (c) { return [size - 1 - c[1], c[0]]; });
  }
  function cellsOf(piece) {
    var c = SHAPES[piece.t].cells;
    for (var i = 0; i < piece.rot; i++) c = rotOnce(c, SHAPES[piece.t].size);
    return c;
  }
  function collides(cells, px, py) {
    for (var i = 0; i < cells.length; i++) {
      var bx = px + cells[i][0], by = py + cells[i][1];
      if (bx < 0 || bx >= COLS || by >= ROWS) return true;
      if (by >= 0 && board[by][bx] !== null) return true;
    }
    return false;
  }

  function spawn() {
    var t = nextType || takeFromQueue();
    cur = { t: t, rot: 0, px: 3, py: 0 };
    cur.cells = cellsOf(cur);
    gravityT = 0; // new piece starts fresh — no leftover soft-drop time
    lockT = 0; lockResets = 0; // fresh lock-delay budget for the new piece
    nextType = takeFromQueue();
    renderNext(nextType);
    if (collides(cur.cells, cur.px, cur.py)) gameOver();
  }

  function tryMove(dx, dy) {
    if (!cur) return false; // cur is null while the line-clear animation runs
    if (collides(cur.cells, cur.px + dx, cur.py + dy)) return false;
    cur.px += dx; cur.py += dy;
    if (lockResets < 12) { lockT = 0; lockResets++; }
    return true;
  }

  function tryRotate() {
    if (!cur) return false; // no piece to rotate during the clear animation
    // cellsOf() ALREADY applies the new rotation. The extra rotOnce() here
    // made the piece jump 180° on the first press — for I/O/S/Z pieces that
    // looks identical, so rotate felt like it needed two presses.
    var rotated = cellsOf({ t: cur.t, rot: (cur.rot + 1) % 4 });
    var kicks = [0, -1, 1, -2, 2];
    for (var i = 0; i < kicks.length; i++) {
      if (!collides(rotated, cur.px + kicks[i], cur.py)) {
        cur.rot = (cur.rot + 1) % 4;
        cur.px += kicks[i];
        cur.cells = rotated;
        if (lockResets < 12) { lockT = 0; lockResets++; }
        sfx(320, 0.05, 'square', 0.03);
        return true;
      }
    }
    return false;
  }

  function ghostRow() {
    var gy = cur.py;
    while (!collides(cur.cells, cur.px, gy + 1)) gy++;
    return gy;
  }

  function hardDrop() {
    if (!cur) return; // nothing to slam while rows are clearing
    var d = 0;
    while (tryMove(0, 1)) d++;
    score += d * 2;
    sfx(110, 0.08, 'sawtooth', 0.07);
    lock();
  }

  function lock() {
    var piece = cur;
    cur = null; // clear immediately so no ghost of the locked piece is drawn
    var topOut = false;
    piece.cells.forEach(function (c) {
      var bx = piece.px + c[0], by = piece.py + c[1];
      if (by < 0) { topOut = true; return; }
      board[by][bx] = SHAPES[piece.t].color;
    });
    if (topOut) { gameOver(); return; }
    sfx(180, 0.05, 'square', 0.04);

    var full = [];
    for (var r = 0; r < ROWS; r++) {
      if (board[r].every(function (v) { return v !== null; })) full.push(r);
    }
    if (full.length) {
      clearing = { rows: full, t: 0 };
      spawnBurst(full);
    } else {
      spawn();
    }
    updateHud();
  }

  function finishClear() {
    var n = clearing.rows.length;
    // remove bottom-up so indexes don't shift while splicing
    clearing.rows.slice().sort(function (a, b) { return b - a; })
      .forEach(function (r) { board.splice(r, 1); });
    for (var i = 0; i < n; i++) board.unshift(new Array(COLS).fill(null));
    score += [0, 100, 300, 500, 800][n] * level;
    lines += n;
    var newLevel = Math.floor(lines / 10) + 1;
    if (newLevel !== level) { level = newLevel; sfx(660, 0.12, 'triangle', 0.06, 0.1); }
    sfx(520, 0.09, 'square', 0.05);
    sfx(780, 0.12, 'square', 0.05, 0.08);
    clearing = null;
    spawn();
    updateHud();
  }

  function gravityInterval() {
    // Soft drop is handled ONLY by the key repeat in updateHold('down').
    // Speeding gravity up here at the same time moved the piece with BOTH
    // systems at once — that is why soft drop felt insanely sensitive.
    return Math.max(80, 800 * Math.pow(0.85, level - 1));
  }

  function stepDown() {
    if (!tryMove(0, 1)) lock();
  }

  function gameOver() {
    state = 'over';
    sfx(220, 0.25, 'sawtooth', 0.07);
    sfx(160, 0.35, 'sawtooth', 0.07, 0.2);
    sfx(110, 0.5, 'sawtooth', 0.07, 0.42);
    showOverlay(
      '<h1>GAME OVER</h1>' +
      '<div class="big">SCORE ' + score + '</div>' +
      '<div class="hint">PRESS ENTER OR TAP TO PLAY AGAIN</div>'
    );
  }

  function startGame() {
    board = [];
    for (var r = 0; r < ROWS; r++) board.push(new Array(COLS).fill(null));
    bag = []; queue = [];
    score = 0; lines = 0; level = 1;
    clearing = null; gravityT = 0; cur = null; nextType = null;
    updateHud();
    spawn();
    hideOverlay();
    state = 'playing';
    sfx(440, 0.08, 'square', 0.05);
    sfx(660, 0.1, 'square', 0.05, 0.09);
  }

  // ---------------- rendering the dynamic layer ----------------
  function renderDynamic() {
    if (!board) return; // before the first game starts
    solidN = 0; ghostN = 0;
    var clearingSet = clearing ? clearing.rows : [];
    for (var r = 0; r < ROWS; r++) {
      for (var c = 0; c < COLS; c++) {
        var v = board[r][c];
        if (v === null) continue;
        if (clearingSet.indexOf(r) !== -1) {
          // pop-and-spin: staggered from the row's center outwards — each
          // cube pokes bigger, spins, then shrinks away into sparks
          var p = clearing.t / CLEAR_MS;
          var dist = Math.abs(c - (COLS - 1) / 2) / ((COLS - 1) / 2);
          var dly = 0.42 * dist;
          var lp = (p - dly) / (1 - dly);
          lp = lp < 0 ? 0 : lp > 1 ? 1 : lp;
          var s, rot;
          if (lp < 0.22) {
            s = 1 + 0.35 * Math.sin((lp / 0.22) * Math.PI / 2); // quick poke-bigger
          } else {
            var q = (lp - 0.22) / 0.78;
            s = 1.35 * Math.pow(1 - q, 1.6); // shrink away
          }
          if (s < 0.02) continue; // fully popped
          rot = lp * 2.4 * ((c + r) % 2 ? 1 : -1);
          addCube(c, r, v, false, { s: s, rot: rot });
        } else addCube(c, r, v, false);
      }
    }
    if (cur && (state === 'playing' || state === 'paused')) {
      var gy = ghostRow();
      if (gy !== cur.py) {
        cur.cells.forEach(function (cc) {
          var by = gy + cc[1];
          if (by >= 0) addCube(cur.px + cc[0], by, SHAPES[cur.t].color, true);
        });
      }
      cur.cells.forEach(function (cc) {
        var by = cur.py + cc[1];
        if (by >= 0) addCube(cur.px + cc[0], by, SHAPES[cur.t].color, false);
      });
    }
    // upload the instance data to the GPU (3 draw calls for all cubes)
    solidInst.count = solidN;
    ghostInst.count = ghostN;
    solidInst.instanceMatrix.needsUpdate = true;
    solidInst.instanceColor.needsUpdate = true;
    ghostInst.instanceMatrix.needsUpdate = true;
    ghostInst.instanceColor.needsUpdate = true;
  }

  // ---------------- HUD / overlays ----------------
  var elScore = document.getElementById('score');
  var elLevel = document.getElementById('level');
  var elLines = document.getElementById('lines');
  var overlay = document.getElementById('overlay');
  function updateHud() {
    elScore.textContent = score;
    elLevel.textContent = level;
    elLines.textContent = lines;
  }
  function showOverlay(html) { overlay.innerHTML = html; overlay.classList.remove('hidden'); }
  function hideOverlay() { overlay.classList.add('hidden'); }

  // ---------------- input ----------------
  var hold = { left: null, right: null, down: null };
  function mkHold() { return { time: 0, last: 0 }; }
  var DAS_DELAY = 250, DAS_REPEAT = 90; // slower auto-repeat: 250ms delay, 90ms between moves

  function updateHold(dirName, ms) {
    var h = hold[dirName];
    if (!h) return;
    h.time += ms;
    if (h.time >= DAS_DELAY && h.time - h.last >= DAS_REPEAT) {
      h.last = h.time;
      if (dirName === 'down') { if (tryMove(0, 1)) { score += 1; updateHud(); } }
      else tryMove(dirName === 'left' ? -1 : 1, 0);
    }
  }

  document.addEventListener('keydown', function (e) {
    var code = e.code;
    if (['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp', 'Space'].indexOf(code) !== -1) e.preventDefault();

    if (state === 'start' || state === 'over') {
      if (code === 'Enter' || code === 'Space') startGame();
      return;
    }
    if (code === 'KeyR') { startGame(); return; }
    if (code === 'KeyP') {
      if (state === 'playing') {
        state = 'paused';
        showOverlay('<h1>PAUSED</h1><div class="hint">PRESS P TO RESUME</div>');
      } else if (state === 'paused') {
        state = 'playing';
        hideOverlay();
      }
      return;
    }
    if (state !== 'playing' || e.repeat) return;

    if (code === 'ArrowLeft')  { hold.left = mkHold();  tryMove(-1, 0); }
    if (code === 'ArrowRight') { hold.right = mkHold(); tryMove(1, 0); }
    if (code === 'ArrowDown')  { hold.down = mkHold();  if (tryMove(0, 1)) { score += 1; updateHud(); } }
    if (code === 'ArrowUp')    tryRotate();
    if (code === 'Space')      hardDrop();
  });

  document.addEventListener('keyup', function (e) {
    if (e.code === 'ArrowLeft') hold.left = null;
    if (e.code === 'ArrowRight') hold.right = null;
    if (e.code === 'ArrowDown') hold.down = null;
  });

  // ---------------- touch controls ----------------
  // tap = rotate · drag sideways = move · drag down = soft drop ·
  // quick flick down = hard drop
  //
  // Why the old version felt "frozen / no response at all":
  //  * it tracked e.touches[0], which is NOT necessarily the finger that
  //    started the drag — a second finger or a palm grazing the screen made
  //    the game follow the wrong touch, and lifting it silently killed the
  //    drag (no response until the next touch started)
  //  * no touchcancel handling: when the browser took a gesture over, the
  //    stale drag state stayed and swallowed later input
  //  * when a piece locked and a new one spawned under the resting finger,
  //    the old anchor stayed at the wall — the next drag yanked the new
  //    piece across the board in a burst ("sticks to the wall instantly")
  // Now: the drag is tracked BY IDENTIFIER, cancelled touches clean up, and
  // the anchor re-centres whenever the active piece changes.
  // Sensitivity: 2 board-widths of drag per cell, 40px/50px dead zones.
  var touch = null;
  function cellPx() {
    // how many screen pixels one board column is worth, right now
    var halfW = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect * camBase.z;
    return innerWidth / (2 * halfW);
  }
  function findTracked(list) {
    if (!touch) return null;
    for (var i = 0; i < list.length; i++) if (list[i].identifier === touch.id) return list[i];
    return null;
  }
  addEventListener('touchstart', function (e) {
    if (state === 'start' || state === 'over') { startGame(); return; }
    if (state !== 'playing' || touch) return; // one drag at a time: extra fingers ignored
    var t = e.changedTouches[0];
    touch = { id: t.identifier, x: t.clientX, y: t.clientY, lastX: t.clientX, lastY: t.clientY,
              moved: false, hOn: false, vOn: false, t0: performance.now(), piece: cur };
  }, { passive: true });
  addEventListener('touchmove', function (e) {
    if (!touch || state !== 'playing') return;
    e.preventDefault();
    var t = findTracked(e.changedTouches);
    if (!t) return; // some OTHER finger moved — keep ignoring it
    var w = cellPx();
    var step = w * 2; // HALF the sensitivity: 2 board-widths per cell
    // the active piece changed (locked & respawned under the finger):
    // re-centre the anchor so the new piece never jumps
    if (touch.piece !== cur) {
      touch.piece = cur;
      touch.x = t.clientX; touch.y = t.clientY;
      touch.lastX = t.clientX; touch.lastY = t.clientY;
      touch.hOn = false; touch.vOn = false;
    }
    // dead zones: must commit before either axis engages
    if (!touch.hOn && Math.abs(t.clientX - touch.x) > 40) { touch.hOn = true; touch.lastX = t.clientX; touch.moved = true; }
    if (!touch.vOn && Math.abs(t.clientY - touch.y) > 50) { touch.vOn = true; touch.lastY = t.clientY; touch.moved = true; }
    if (touch.hOn) {
      // piece follows the finger; the anchor moves with each consumed cell,
      // so it stays locked to the finger for the whole drag (and presses
      // against walls instead of banking up a burst for later)
      var dx = t.clientX - touch.lastX;
      while (dx <= -step) { tryMove(-1, 0); touch.lastX += step; dx += step; }
      while (dx >= step)  { tryMove(1, 0);  touch.lastX -= step; dx -= step; }
    }
    if (touch.vOn) {
      var vstep = w * 3; // even less sensitive vertically
      var dy = t.clientY - touch.lastY;
      // only downward drags soft-drop; dragging back up does nothing
      while (dy >= vstep) {
        if (tryMove(0, 1)) { score += 1; updateHud(); }
        touch.lastY += vstep; dy -= vstep;
      }
      if (dy < -vstep) touch.lastY = t.clientY; // re-anchor on upward pull
    }
  }, { passive: false });
  function finishTouch(e, cancelled) {
    if (!touch) return;
    var t = findTracked(e.changedTouches);
    if (!t) return; // not our finger
    if (!cancelled) {
      var dy = t.clientY - touch.y;
      var dt = performance.now() - touch.t0;
      if (!touch.moved && dt < 350) tryRotate();                 // tap = rotate
      else if (dy < -80 && Math.abs(dy) > Math.abs(t.clientX - touch.x)) tryRotate(); // swipe up
      // hard drop = quick flick down: needs both distance AND speed
      else if (dy > 100 && dy / dt > 1.2) hardDrop();
    }
    touch = null;
  }
  addEventListener('touchend', function (e) { finishTouch(e, false); });
  addEventListener('touchcancel', function (e) { finishTouch(e, true); }); // browser took over: clean up, fire nothing

  // ---------------- main loop ----------------
  var lastT = performance.now();
  var fpsAcc = 0, fpsN = 0;
  function loop(now) {
    requestAnimationFrame(loop);
    var dt = Math.min(now - lastT, 100);
    lastT = now;
    updateBurst(dt / 1000);

    // adaptive resolution: if the average frame takes >20ms the GPU is
    // behind, so render at a lower internal resolution (down to 50%).
    // STRICTLY one-way: setPixelRatio reallocates the whole GL buffer, which
    // hitches on marginal phones. The old code raised the resolution again
    // when frames got fast — on slow devices that oscillated (drop → faster →
    // raise → slower → drop...) and re-hitched every ~1s, reading as "the game
    // freezes for a moment". Once lowered, it stays lowered.
    fpsAcc += dt; fpsN++;
    if (fpsN >= 45) { // react every ~0.75s instead of waiting ~1.5-3s
      var avgMs = fpsAcc / fpsN;
      if (avgMs > 20 && resScale > 0.5) {
        resScale = Math.max(0.5, resScale - 0.25);
        renderer.setPixelRatio(pixelBase * resScale);
      }
      fpsAcc = 0; fpsN = 0;
    }

    if (state === 'playing') {
      updateHold('left', dt);
      updateHold('right', dt);
      updateHold('down', dt);

      if (clearing) {
        clearing.t += dt;
        if (clearing.t > CLEAR_MS) finishClear();
      } else if (cur) {
        if (collides(cur.cells, cur.px, cur.py + 1)) {
          // GROUNDED: lock after a short predictable delay instead of waiting
          // for the next gravity tick (the old behaviour looked like a freeze)
          lockT += dt;
          if (lockT >= LOCK_DELAY_MS) lock();
        } else {
          lockT = 0;
          gravityT += dt;
          var interval = gravityInterval();
          while (gravityT > interval) {
            gravityT -= interval;
            var piece = cur;
            stepDown();
            if (cur !== piece || clearing) break; // piece locked or rows clearing: don't step the new piece
          }
        }
      }
    }

    // camera stays dead-center and perfectly still (camBase.z is applied
    // here so window resizes take effect). The 3D feel comes from the
    // scene's depth, not from moving the camera around.
    var t = now * 0.001;
    camera.position.set(camBase.x, camBase.y, camBase.z);
    camera.lookAt(0, 9.0, 0);
    dust.rotation.y = Math.sin(t * 0.07) * 0.12; // slow drift of the far dust

    // next-piece preview spin
    nextGroup.rotation.y = Math.sin(t * 0.9) * 0.55;
    nextGroup.rotation.x = 0.22;
    nextRenderer.render(nextScene, nextCam);

    renderDynamic();
    renderer.render(scene, camera);
  }

  addEventListener('resize', function () {
    camera.aspect = innerWidth / innerHeight;
    // keep the whole 20-row board visible on narrow screens
    var tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    // phones: the score pill + next box sit at the top corners, so the board
    // needs extra headroom instead of sliding underneath the panels
    var needV = innerWidth <= 720 ? 15.5 : 12.0; // 12.0 = board + margin + keys-bar space
    var need = Math.max(needV / tan, 6.4 / (tan * camera.aspect));
    camBase.z = need;
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  });
  addEventListener('load', function () {
    var ev = new Event('resize'); dispatchEvent(ev);
  });
  // also handle the case where script runs after load
  if (document.readyState === 'complete') dispatchEvent(new Event('resize'));

  requestAnimationFrame(loop);
})();

// 由 scripts/build-site.mjs 从 extension/light.js 和 extension/moon-worker.js 生成，不要手改。
(() => {
// 月光的数据：录音进程每 4 秒记一个响度，面板再把它排成从海平线到岸边的一条光。
// 与浏览器无关，可单独测试。只记响度，不含任何声音内容。
const LIGHT_STEP_MS = 4000;
const LIGHT_POINTS = 360;
const toByte = (db) => Math.round((Math.max(-100, Math.min(0, db)) + 100) * 2.55);

class LightTrace {
  constructor() {
    this.levels = [];
    this.startedAt = null;
    this.power = 0;
    this.samples = 0;
  }
  // now 用单调时钟。电平未知也要推进时间，否则后面的光会整体错位。
  observe(db, now) {
    this.startedAt ??= now;
    const slot = Math.floor((now - this.startedAt) / LIGHT_STEP_MS);
    if (slot > this.levels.length) {
      this.levels.push(this.samples ? toByte(10 * Math.log10(this.power / this.samples)) : 0);
      while (this.levels.length < slot) this.levels.push(0);
      this.power = this.samples = 0;
    }
    if (!Number.isFinite(db)) return;
    this.power += 10 ** (db / 10);
    this.samples++;
  }
  // 随录音存进账本的一份：固定 480 个字符，不随时长变大。含还没满 4 秒的最后一格。
  pack() {
    const rest = this.samples ? 10 * Math.log10(this.power / this.samples) : null;
    return btoa(String.fromCharCode(...shape(this.levels, rest)));
  }
  since(from) {
    const start = Number.isInteger(from) && from >= 0 && from <= this.levels.length ? from : 0;
    return { from: start, levels: this.levels.slice(start) };
  }
}

const unpackLight = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

// 光已经铺到离岸多近（0～1）。总时长事先不知道：开头走得快，越近岸越慢，五小时左右到岸边。
const reach = (ms) =>
  ms > 0 ? 0.1 + 0.9 * (1 - Math.exp(-((ms / 2_400_000) ** 0.6))) : 0.1;

// 按本场的安静与响亮拉开对比；至少留 24 dB 的跨度，免得把底噪放大成满屏的光。
function shape(levels, liveDb) {
  const all = Number.isFinite(liveDb) ? [...levels, toByte(liveDb)] : levels;
  const out = new Uint8Array(LIGHT_POINTS);
  if (!all.length) return out;
  const sorted = Float32Array.from(all).sort();
  const at = (q) => sorted[Math.round((sorted.length - 1) * q)] / 2.55 - 100;
  const high = Math.max(-45, at(0.96));
  const low = Math.min(high - 24, Math.max(-62, at(0.04)));
  for (let i = 0; i < LIGHT_POINTS; i++) {
    const a = (i / LIGHT_POINTS) * all.length,
      b = ((i + 1) / LIGHT_POINTS) * all.length;
    let value = 0;
    if (b - a >= 1) {
      const from = Math.floor(a),
        to = Math.max(from + 1, Math.floor(b));
      for (let j = from; j < to; j++) value += all[j];
      value /= to - from;
    } else {
      const x = Math.max(0, Math.min(all.length - 1, (a + b) / 2 - 0.5)),
        j = Math.floor(x);
      value = all[j] + ((all[j + 1] ?? all[j]) - all[j]) * (x - j);
    }
    const v = (value / 2.55 - 100 - low) / (high - low);
    out[i] = Math.round(Math.max(0, Math.min(1, v)) * 255);
  }
  return out;
}

// 天顶、海平线、深水、月亮。按开录的钟点选。
const SKIES = {
  dawn: ['2a2b4d', 'b9a3b4', '191c38', 'fff2e2'],
  day: ['34506e', 'f0bfa2', '1c3450', 'fff1da'],
  dusk: ['3b3a5c', 'e8a48c', '232744', 'ffe3bd'],
  night: ['14233f', '8fa3b0', '0c1a30', 'fff0cf'],
  late: ['0b1c24', '4f7579', '071318', 'f3f7ee'],
};
function sky(hour) {
  if (hour < 5) return SKIES.late;
  if (hour < 8) return SKIES.dawn;
  if (hour < 17) return SKIES.day;
  return hour < 21 ? SKIES.dusk : SKIES.night;
}

// 月光的绘制线程。面板和录音进程共用一个主线程，编译着色器和等显卡都放在这里，不占录音的时间。
// 消息：init／show／hold／settle／photo／hide／level／history／view 进，ready／lost／photo 出。界面一侧见 moon.js。

const VERTEX = `#version 300 es
void main(){vec2 p=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.);gl_Position=vec4(p,0,1);}`;
const fragment = (samples) => `#version 300 es
#define AA ${samples}
precision highp float;
uniform vec2 R;
uniform float T,G,B;
uniform vec3 a,b,c,m;
uniform sampler2D D;out vec4 O;
float h(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);
return fract(p.x*p.y);}
float n(vec2 p){
vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}
float fb(vec2 p){
float s=0.,w=.5;
for(int i=0;i<5;i++){
s+=w*n(p);p=p*2.03+17.1;
w*=.5;}
return s;}
const float H=.47;
const vec2 M=vec2(0.,.325);
vec3 sky(vec2 p){
float y=clamp(p.y/H,0.,1.);
vec3 s=mix(a,mix(a,b,.55),smoothstep(.0,.72,y));
s=mix(s,b,smoothstep(.5,1.02,y));
 float cl=fb(vec2(p.x*1.7+3.,p.y*11.)+T*.004);
s=mix(s,mix(b,m,.25),smoothstep(.52,.85,cl)*.26*smoothstep(.1,.8,y));
 float d=length(p-M);
s+=m*((.26+.16*B)*exp(-d*7.)+.12*exp(-d*2.4));
return s;}
vec3 px(vec2 f){
vec2 p=vec2((f.x-.5*R.x)/R.x,1.-f.y/R.y);p.y*=1.;
float k=R.y/R.x;
 vec2 e=vec2(p.x,(p.y-M.y)*k);
float r=length(e);
 if(p.y<H){
vec3 s=sky(vec2(p.x,M.y+e.y*1.));
float w=fwidth(r);
float disc=1.-smoothstep(min(.075,.11*k)-w,min(.075,.11*k)+w,r);
  float mar=fb(e*21.+vec2(7.9,3.3));
vec3 mc=m*(1.05-.13*smoothstep(.40,.62,mar)*(1.-smoothstep(.05,.08,r)*.6)-.08*smoothstep(.02,.09,r));
  float veil=smoothstep(.02,.09,e.y)*.55;
s=mix(s,mix(mc,s,veil*.5),disc);
  float hill=.010+.020*fb(vec2(p.x*3.+9.,1.))*smoothstep(-.05,.5,abs(p.x+.08));
s=mix(s,mix(b,c,.42),smoothstep(H-hill-.0012,H-hill+.0012,p.y)*.75);
return s;}
 float d=(p.y-H)/(1.-H),z=1./(d+.045),t=clamp(d,0.,1.);
 float tt=t+(n(vec2(p.x*7.,d*14.))-.5)*.012;
float v=(texture(D,vec2(tt/G-.004,.5)).r+texture(D,vec2(tt/G,.5)).r*2.+texture(D,vec2(tt/G+.004,.5)).r)*.25,on=1.-smoothstep(G-.012,G+.004,tt);
 vec3 w=mix(mix(b,c,.30),c,smoothstep(0.,.62,pow(d,.62)));
w=mix(w,a*.72,.25*d);
 float u=p.x*z;
float sw=fb(vec2(u*.55+T*.03,z*2.6-T*.10))-.5,s2=fb(vec2(u*2.2-T*.05,z*7.+T*.16))-.5;
 w*=1.+.55*sw+.30*s2;
w+=b*.10*smoothstep(.08,.35,sw+.4*s2);
 float W=.030+.29*v*v+.05*v;
W*=1.-.72*smoothstep(G-.09,G,tt);
float g=exp(-pow(abs(p.x+sw*.05)/W,1.7));
 float L=0.;
 for(int i=0;i<3;i++){
float fi=float(i),row=mix(66.,29.,sqrt(d))*(1.+fi*.55);
float yy=d*row*1.0+sw*mix(1.2,3.4,d)+(n(vec2(p.x*mix(9.,4.,d)+fi*5.,d*22.+T*.1))-.5)*mix(.5,1.5,d)+fi*7.3-T*(.10+.05*fi);
float id=floor(yy),fy=fract(yy);
  float sc=mix(26.,6.5,sqrt(d))*(1.+fi*.7);
float xx=p.x*sc+h(vec2(id,fi))*31.+T*.12*(h(vec2(id,fi+3.))-.5);
  float nn=n(vec2(xx,id*3.7+T*.22+fi*11.))*.72+.28*n(vec2(xx*2.7,id*1.9-T*.3));
float th=1.-g*mix(.80,.68,sqrt(d));
float dash=smoothstep(th,th+.10,nn);
  float fl=1.-pow(abs(fy*2.-1.),2.2)/max(.12,min(1.,(nn-th)*3.2+.25));L+=dash*smoothstep(0.,.5,fl)*(1.-.10*fi);}
 vec3 gl=mix(m,mix(m,b,.45),smoothstep(.2,1.,abs(p.x)/(W+.05)));
 w+=m*b*.34*exp(-pow(abs(p.x)/(W*1.5+.04),1.5))*on;
w=mix(w,gl*1.03,clamp(L,0.,1.)*on);
 w=mix(mix(b,m,.10),w,smoothstep(0.,.035,d)*.75+.25);
return w;}
void main(){
vec3 s=vec3(0);
for(int i=0;i<AA;i++)s+=px(gl_FragCoord.xy+vec2(float(i%2)-.5,AA>2?float(i/2)-.5:float(i%2)-.5)*.5);
s/=float(AA);
 vec2 p=gl_FragCoord.xy/R;
s*=1.-.30*pow(length((p-.5)*vec2(.9,1.)),2.2);
 float g=h(floor(gl_FragCoord.xy)+fract(floor(T*8.)*.137)*91.)-.5;
s+=g*.030;
s=s*1.02/(1.+max(s-1.,0.)*.5);O=vec4(s,1);}`;
const rgb = (hex) => [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const FRAME_MS = 80;

async function createMoon(canvas, view) {
  const gl = canvas.getContext('webgl2', { antialias: false, powerPreference: 'low-power' });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, fragment(2)],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  // 首次编译可能要几百毫秒。交给显卡后台做，面板先能点。
  const parallel = gl.getExtension('KHR_parallel_shader_compile');
  while (parallel && !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR))
    await new Promise((resolve) => setTimeout(resolve, 16));
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  for (const key of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
    gl.texParameteri(gl.TEXTURE_2D, key, gl.LINEAR);
  for (const key of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
    gl.texParameteri(gl.TEXTURE_2D, key, gl.CLAMP_TO_EDGE);
  const at = Object.fromEntries(
    [...'RTGBabcm'].map((name) => [name, gl.getUniformLocation(program, name)]),
  );
  let startedAt = 0,
    endedAt = 0,
    levels = [],
    fixed = null,
    live = null,
    glow = 0,
    frame = 0,
    last = 0,
    opened = 0,
    interval = FRAME_MS,
    measured = 0;
  const pixel = new Uint8Array(4);
  function draw(now) {
    const width = Math.round(view.width * Math.min(view.scale, 2)),
      height = Math.round(view.height * Math.min(view.scale, 2));
    if (!width || !height) return;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      gl.viewport(0, 0, width, height);
    }
    // 打开面板时光从远处铺过来，之后跟着录音慢慢走。
    const intro = view.reduced ? 1 : 1 - (1 - Math.min(1, (now - opened) / 900)) ** 3;
    const loud = Number.isFinite(live) ? Math.max(0, Math.min(1, (live + 55) / 40)) : 0;
    glow += (loud - glow) * 0.3;
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.R8,
      LIGHT_POINTS,
      1,
      0,
      gl.RED,
      gl.UNSIGNED_BYTE,
      fixed || shape(levels, live),
    );
    gl.uniform2f(at.R, width, height);
    gl.uniform1f(at.T, view.reduced ? 20 : 20 + ((now / 1000) % 3600));
    gl.uniform1f(at.G, Math.max(0.02, reach((endedAt || Date.now()) - startedAt) * intro));
    gl.uniform1f(at.B, glow);
    const from = performance.now();
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // 头几帧量一下实际耗时；显卡太弱就每秒只画一次，不和录音抢机器。
    if (measured < 4) {
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      if (++measured === 4 && performance.now() - from > 30) interval = 1000;
    }
  }
  function loop(now) {
    frame = requestAnimationFrame(loop);
    if (now - last < (view.reduced ? 1000 : interval)) return;
    last = now;
    draw(now);
  }
  canvas.addEventListener('webglcontextlost', () => {
    cancelAnimationFrame(frame);
    dispatchEvent(new Event('shiyin-sea-lost'));
  });
  // 先空画一次，让显卡把首帧的准备做完，面板切过来时就是现成的。
  startedAt = Date.now();
  paintSky(startedAt);
  draw(performance.now());
  measured = 0;
  function paintSky(time) {
    sky(new Date(time).getHours()).forEach((hex, i) => gl.uniform3fv(at['abcm'[i]], rgb(hex)));
  }
  function open(time) {
    if (frame && time === startedAt) return;
    cancelAnimationFrame(frame);
    startedAt = time;
    opened = performance.now();
    last = 0;
    paintSky(time);
    frame = requestAnimationFrame(loop);
  }
  return {
    show(time) {
      endedAt = 0;
      fixed = null;
      open(time);
    },
    // 录完的一场：光停在最后的样子，水面继续动。
    settle(session) {
      endedAt = session.endedAt;
      fixed = session.light;
      live = null;
      open(session.startedAt);
    },
    // 录音库每场一张，画完就交出去。
    photo({ id, light, startedAt: from, endedAt: to }) {
      startedAt = from;
      endedAt = to;
      fixed = light;
      opened = -1e6;
      paintSky(from);
      draw(0);
      const bitmap = canvas.transferToImageBitmap();
      postMessage({ type: 'photo', id, bitmap }, [bitmap]);
    },
    // 保存时光停在原处，水面继续动。
    hold() {
      endedAt ||= Date.now();
      live = null;
    },
    view(next) {
      Object.assign(view, next);
    },
    hide() {
      cancelAnimationFrame(frame);
      frame = 0;
      levels = [];
      live = null;
    },
    level(db) {
      live = db;
    },
    history(values) {
      levels = values;
    },
  };
}

window.shiyinSea = createMoon;
})();

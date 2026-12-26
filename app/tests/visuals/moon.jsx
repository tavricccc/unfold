const S = [{ a: 90, near: false }, { a: 180, near: true }, { a: 45, near: true }];
const lit = (a, r) => {
  const q = a * Math.PI / 180, side = Math.sin(q) >= 0 ? 1 : -1, pts = [], back = [];
  for (let i = 0; i <= 40; i++) {
    const t = (-90 + i * 4.5) * Math.PI / 180, c = Math.cos(t) * r * side, y = r * Math.sin(t);
    pts.push([c, y]); back.unshift([Math.cos(q) * c, y]);
  }
  return pts.concat(back);
};
function App() {
  const [v, set] = useSteps(S);
  const q = v.a * Math.PI / 180, x = 470 + 140 * Math.cos(q), y = 240 - 140 * Math.sin(q);
  return <Scene w={800} h={480} label="月球繞地球">
    <Icon name="sun" x={730} y={240} size={48} color="accent" />
    <Label x={730} y={286}>太陽</Label>
    {[150, 210, 270, 330].map((k) => <Arrow key={k} from={[690, k]} to={[640, k]} color="accent" />)}
    <circle cx={470} cy={240} r={140} fill="none" stroke="var(--line)" stroke-width={1.5} />
    <Dot x={470} y={240} r={20} color="muted" label="地球" place="bottom" />
    <Show when={v.near}><Line from={[470, 240]} to={[x, y]} dashed color="faint" /></Show>
    <Drag x={x} y={y} label="月球" onMove={(px, py) => set({ a: (Math.atan2(240 - py, px - 470) * 180 / Math.PI + 360) % 360 })}>
      <circle r={22} fill="var(--sub)" stroke="var(--fg-3)" />
      <path d="M0 -22A22 22 0 0 1 0 22Z" fill="var(--acc)" />
      <Label x={0} y={38}>月球</Label>
    </Drag>
    <g transform="translate(150 230)">
      <circle r={72} fill="var(--sub)" stroke="var(--fg-3)" />
      <Shape points={lit(v.a, 72)} fill="accent" color="none" />
      <Label x={0} y={-98} color="muted">{'在台灣看到的\n月亮'}</Label>
    </g>
  </Scene>;
}

const K = { 棒球: 0.007, 乒乓球: 0.126 };
const S = [{ deg: 45, ball: '棒球', dots: false }, { deg: 30, ball: '棒球', dots: true }, { deg: 38, ball: '乒乓球', dots: true }];
const fly = (k, deg) => {
  const pts = [[0, 0]], dt = 0.01;
  let x = 0, y = 0, u = 25 * Math.cos(deg * Math.PI / 180), w = 25 * Math.sin(deg * Math.PI / 180);
  for (let i = 1; i < 800; i++) {
    const q = Math.hypot(u, w);
    u -= k * q * u * dt; w -= (10 + k * q * w) * dt; x += u * dt; y += w * dt;
    if (y < 0) break;
    pts.push([x, y]);
  }
  return pts;
};
export default function App() {
  const [v, set] = useSteps(S);
  const free = fly(0, v.deg), real = fly(K[v.ball], v.deg), end = real[real.length - 1][0];
  return <>
    <Scene w={800} h={430} label="有空氣阻力和沒有空氣阻力的軌跡">
      <Axes x={[0, 70]} y={[0, 32]} at={[10, 10, 780, 410]} xLabel="距離（m）" yLabel="高度（m）" equal>
        <Shape points={free} open color="faint" dashed />
        <Shape points={real} open width={3} />
        <Show when={v.dots}>{real.filter((_, i) => i % 50 === 0).map((p, i) => <Dot key={i} x={p[0]} y={p[1]} r={4} color="ink" />)}</Show>
        <Arrow from={[0, 0]} to={[8 * Math.cos(v.deg * Math.PI / 180), 8 * Math.sin(v.deg * Math.PI / 180)]} width={3} label="出手方向" />
      </Axes>
    </Scene>
    <Controls>
      <Choice label="球" options={Object.keys(K)} value={v.ball} onChange={(ball) => set({ ball })} />
      <Slider label="仰角" value={v.deg} min={10} max={80} step={1} unit="°" onChange={(deg) => set({ deg })} />
      <Value label="射程" value={end} digits={1} unit="m" />
    </Controls>
  </>;
}

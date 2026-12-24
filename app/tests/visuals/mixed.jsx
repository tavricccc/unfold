const S = [{ n: 4 }, { n: 8 }, { n: 12 }];
function App() {
  const [v, set] = useSteps(S);
  const [on, setOn] = useState(false);
  const t = useClock(on);
  return <>
    <Row>
      <Scene w={420} h={400}>
        <Shape points={Array.from({ length: Math.round(v.n) }, (_, i) => [210 + 150 * Math.cos(i * 2 * Math.PI / Math.round(v.n) + t), 200 + 150 * Math.sin(i * 2 * Math.PI / Math.round(v.n) + t)])} />
        <Label x={210} y={200} size={18} bold>{Math.round(v.n)} 邊形</Label>
        <Arrow from={[60, 380]} to={[360, 380]} both bend={0.08} label="直徑 2r" color="muted" />
      </Scene>
      <Kit kind="chart" spec={{ type: 'bar', title: '內接多邊形的周長', labels: ['4', '8', '12', '圓'], series: [{ id: 'p', name: '周長', values: [5.66, 6.12, 6.21, 6.28] }] }} />
    </Row>
    <Controls>
      <Slider label="邊數" value={Math.round(v.n)} min={3} max={24} step={1} onChange={(n) => set({ n })} />
      <Toggle label="轉動" value={on} onChange={setOn} />
      <Button label="變成 24 邊" onClick={() => set({ n: 24 })} />
    </Controls>
  </>;
}

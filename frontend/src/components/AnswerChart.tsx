import { useState } from 'react'
import { GRAPHIC_FONT, LEGEND_FONT } from '../lib/vizType'
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ComposedChart, LabelList, Legend, Line, LineChart, Pie, PieChart, ReferenceLine, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis } from 'recharts'
import { chartViews, differenceRows, isAdditiveUnit, paretoRows, type ChartView } from '../lib/chartViews'
import type { ChartSpec } from '../types/api'
import { truncateAxisLabel } from '../lib/answerFormatting'
import {
  compareTimeAxisValues,
  formatBusinessLabel,
  formatBusinessValue,
  formatTimeAxisLabel,
  isTimeAxisField,
} from '../lib/businessPresentation'
import { ASSISTANT_CHART_CLASS } from './ConversationInner'

// Cloudera palette: electric indigo draws the data, then blue, orange and dark navy for further series.
const COLORS = ['#FF5A14', '#5351F6', '#3779D6', '#17113F']
/** A share of the whole can have up to six slices: the four brand colours, then lighter orange and indigo. */
const PIE_COLORS = [...COLORS, '#FFA47A', '#A9A8FB']
const tick = { fontSize: GRAPHIC_FONT, fill: '#64748B' }
// The legend is a list under the chart, so the bottom margin only holds the axis labels (the angled ones need more).
const CHART_MARGIN_DENSE_BOTTOM = 24
const CHART_MARGIN_DENSE_BOTTOM_EMBEDDED = 12
const CHART_MARGIN_DEFAULT_BOTTOM = 8
const CHART_MARGIN_DEFAULT_BOTTOM_EMBEDDED = 4
/** Extra headroom above tallest bar/line so values do not touch the chart top. */
const Y_AXIS_HEADROOM = 1.2

/** The axis top rounded up to a figure a reader can read (1.5T, not 1459.6B), so the last tick is a round number too. */
export function niceCeiling(value: number): number {
  if (!(value > 0)) return value
  const magnitude = 10 ** Math.floor(Math.log10(value))
  const step = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(candidate => candidate * magnitude >= value - 1e-9) ?? 10
  return step * magnitude
}

function formatAxisNumber(value: number): string {
  const abs = Math.abs(value)
  if (abs >= 1_000_000_000_000) return `${(value / 1_000_000_000_000).toFixed(abs % 1_000_000_000_000 === 0 ? 0 : 1)}T`
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(abs % 1_000_000_000 === 0 ? 0 : 1)}B`
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(abs % 1_000_000 === 0 ? 0 : 1)}M`
  if (abs >= 1_000) return `${(value / 1_000).toFixed(abs % 1_000 === 0 ? 0 : 1)}K`
  return String(value)
}

function formatTooltipValue(value: unknown, locale = 'en-US'): string {
  return typeof value === 'number' ? value.toLocaleString(locale, { maximumFractionDigits: 2 }) : String(value ?? '')
}

/** What the plotted metric is, so a reader knows the number and which way is good. */
export type ChartMetric = {
  label?: string | null
  unitFormat?: string | null
  description?: string | null
  better?: 'up' | 'down' | null
  /** How numbers are written: the answer's language ("id-ID" gives 16,07%). */
  locale?: string | null
  /** Whether the measure adds up across groups (from its expression), which decides whether a share or a Pareto is honest. */
  additive?: boolean | null
}

export function AnswerChart({
  chart,
  rows,
  className = '',
  embedded = false,
  hideTitle = false,
  exportId = '',
  metric,
  overall = null,
}: {
  chart: ChartSpec | null
  rows: Record<string, unknown>[]
  className?: string
  /** Render inside a parent card (no outer answer-surface). */
  embedded?: boolean
  hideTitle?: boolean
  /** The id of the answer this chart belongs to, so the PDF export pairs it with the right turn. */
  exportId?: string
  /** The metric plotted as metric_value: its name (not "metric_value"), unit, definition and which way is good. */
  metric?: ChartMetric
  /** The metric over all groups, when known: it allows the "vs overall" view of a rate. */
  overall?: number | null
}) {
  const [picked, setPicked] = useState<ChartView | null>(null)
  if (!chart || chart.type === 'table' || chart.type === 'kpi' || !chart.x || !chart.y || !rows.length) return null
  // A series must be a category: the value column (or the x axis) as a series gives each point its own colour and a
  // legend made of numbers.
  const declaredSeries = chart.series ?? null
  // A result with two text columns where the first repeats (a regional for each product) is a comparison: the second column is the
  // series, even when the model did not say so.
  const inferredSeries =
    !declaredSeries && chart.type === 'bar' && new Set(rows.map(row => String(row[chart.x!] ?? ''))).size < rows.length
      ? Object.keys(rows[0] ?? {}).find(
          column =>
            column !== chart.x &&
            column !== chart.y &&
            !column.startsWith('__') &&
            rows.every(row => typeof row[column] === 'string') &&
            new Set(rows.map(row => `${String(row[chart.x!] ?? '')}\u0000${String(row[column] ?? '')}`)).size === rows.length,
        ) ?? null
      : null
  const candidateSeries = declaredSeries ?? inferredSeries
  const seriesSample = candidateSeries ? rows[0]?.[candidateSeries] : undefined
  const validSeries =
    candidateSeries &&
    candidateSeries !== chart.y &&
    candidateSeries !== chart.x &&
    typeof seriesSample !== 'number' &&
    candidateSeries in (rows[0] ?? {})
      ? candidateSeries
      : null
  const additiveMeasure = typeof metric?.additive === 'boolean' ? metric.additive : isAdditiveUnit(metric?.unitFormat)
  // Six colours are readable. More series are kept as the five largest plus "Others" when the measure adds up (a volume does); a
  // rate cannot be added, so it falls back to one bar per pair.
  const MAX_SERIES = 6
  const othersName = (metric?.locale ?? '').startsWith('id') ? 'Lainnya' : 'Others'
  const seriesRows: Record<string, unknown>[] = (() => {
    if (!validSeries) return rows
    const names = [...new Set(rows.map(row => String(row[validSeries] ?? 'Unknown')))]
    if (names.length <= MAX_SERIES || !additiveMeasure) return rows
    const totals = new Map<string, number>()
    for (const row of rows) {
      const name = String(row[validSeries] ?? 'Unknown')
      totals.set(name, (totals.get(name) ?? 0) + (Number(row[chart.y!]) || 0))
    }
    const keep = new Set([...names].sort((a, b) => (totals.get(b) ?? 0) - (totals.get(a) ?? 0)).slice(0, MAX_SERIES - 1))
    return rows.map(row => (keep.has(String(row[validSeries] ?? 'Unknown')) ? row : { ...row, [validSeries]: othersName }))
  })()
  const tooManySeries = Boolean(validSeries) && !additiveMeasure && new Set(rows.map(row => String(row[validSeries!] ?? ''))).size > MAX_SERIES
  const series = tooManySeries ? null : validSeries
  const seriesNames = series ? [...new Set(seriesRows.map(row => String(row[series!] ?? 'Unknown')))] : []
  const flattenRankingSeries = chart.type === 'bar' && Boolean(series) && rows.length > 1 && seriesNames.length === rows.length
  // The same label on several bars (a terminal that serves three provinces) is not a label: the other text column of the row is
  // added, so each bar says what it is ("Panjang · Lampung").
  const labelExtra =
    !series && chart.type === 'bar' && !declaredSeries && new Set(rows.map(row => String(row[chart.x!] ?? ''))).size < rows.length
      ? Object.keys(rows[0] ?? {}).find(
          column => column !== chart.x && column !== chart.y && !column.startsWith('__') && rows.every(row => typeof row[column] === 'string'),
        ) ?? null
      : null
  const labelRows = labelExtra ? rows.map(row => ({ ...row, [chart.x!]: `${String(row[chart.x!] ?? '')} · ${String(row[labelExtra] ?? '')}` })) : rows
  const xKey = flattenRankingSeries || labelExtra ? '__category' : chart.x
  const visibleSeriesNames = flattenRankingSeries ? [] : seriesNames
  const yField = chart.y!
  const coerceY = (value: unknown): number | null => {
    if (value === null || value === undefined || value === '') return null
    if (typeof value === 'number' && Number.isFinite(value)) return value
    const parsed = Number(String(value).replace(/,/g, ''))
    return Number.isFinite(parsed) ? parsed : null
  }
  const rawYValues = rows.map(row => coerceY(row[yField])).filter((v): v is number => v !== null)
  const plausibleY = rawYValues.filter(v => v >= 0 && v < 1e18)
  const maxY = (plausibleY.length ? plausibleY : rawYValues).length
    ? Math.max(...(plausibleY.length ? plausibleY : rawYValues))
    : 0
  const scaleRatioToPercent =
    chart.type === 'bar' &&
    yField === 'metric_value' &&
    rawYValues.every(value => value >= 0 && value <= 1.5) &&
    (maxY <= 1 || /fill rate|service level|sl\b/i.test(chart.title))
  const toDisplayY = (value: unknown) => {
    const numeric = coerceY(value) ?? 0
    return scaleRatioToPercent ? numeric * 100 : numeric
  }
  let data: Record<string, unknown>[] = flattenRankingSeries
    ? rows.map(row => ({ ...row, __category: `${String(row[chart.x!] ?? '')} · ${String(row[series!] ?? 'Unknown')}`, [yField]: toDisplayY(row[yField]) }))
    : seriesNames.length
    ? [...seriesRows.reduce((groups, row) => {
        const category = String(row[chart.x!] ?? '')
        const point = groups.get(category) || { [chart.x!]: row[chart.x!] }
        const name = String(row[series!] ?? 'Unknown')
        // Rows folded into "Others" land on the same key, so they add up.
        point[name] = (Number(point[name]) || 0) + toDisplayY(row[chart.y!])
        groups.set(category, point)
        return groups
      }, new Map<string, Record<string, unknown>>()).values()]
    : rows.map(row => ({
        ...row,
        ...(labelExtra ? { __category: `${String(row[chart.x!] ?? '')} · ${String(row[labelExtra] ?? '')}` } : {}),
        [yField]: toDisplayY(row[yField]),
      }))
  const timeOnX = isTimeAxisField(chart.x ?? '')
  if (timeOnX && data.length > 1) {
    data = [...data].sort((left, right) =>
      compareTimeAxisValues(left[chart.x!], right[chart.x!]),
    )
    data = data.map(row => ({
      ...row,
      __time_tick:
        formatTimeAxisLabel(row[chart.x!]) ??
        truncateAxisLabel(String(row[chart.x!] ?? ''), 16),
    }))
  }
  // A comparison reads from the largest group down.
  if (series && !timeOnX && data.length > 1) {
    const total = (row: Record<string, unknown>) => seriesNames.reduce((sum, name) => sum + (Number(row[name]) || 0), 0)
    data = [...data].sort((left, right) => total(right) - total(left))
  }
  const displayXKey = timeOnX ? '__time_tick' : xKey
  const categoryCount = data.length
  const denseTimeAxis =
    timeOnX && (chart.type === 'line' || chart.type === 'area') && categoryCount >= 4
  const denseBarCategories = chart.type === 'bar' && categoryCount >= 6
  const denseCategories = denseBarCategories || denseTimeAxis
  const chartMargin = {
    // Room above the tallest bar for the value written on it.
    top: embedded ? 18 : 22,
    right: 16,
    bottom: denseTimeAxis
      ? embedded
        ? 24
        : 36
      : denseBarCategories
        ? embedded
          ? CHART_MARGIN_DENSE_BOTTOM_EMBEDDED
          : CHART_MARGIN_DENSE_BOTTOM
        : embedded
          ? CHART_MARGIN_DEFAULT_BOTTOM_EMBEDDED
          : CHART_MARGIN_DEFAULT_BOTTOM,
    left: 4,
  }
  const keys = visibleSeriesNames.length ? visibleSeriesNames : [yField]
  const yHeadroom = denseTimeAxis ? 1.1 : Y_AXIS_HEADROOM
  const yCeiling =
    maxY > 0 ? niceCeiling(maxY * yHeadroom) : scaleRatioToPercent ? 100 : 1
  const yDomain: [number, number] = scaleRatioToPercent
    ? [0, Math.min(100, yCeiling)]
    : [0, yCeiling]

  const xTickInterval = denseTimeAxis
    ? Math.max(0, Math.floor(categoryCount / 6) - 1)
    : denseCategories
      ? 0
      : 'preserveStartEnd'

  const xTickProps = denseTimeAxis
    ? { ...tick, dy: 4 }
    : denseCategories
      ? { ...tick, dy: 6 }
      : tick

  const xAxis = (
    <XAxis
      dataKey={displayXKey}
      tick={xTickProps}
      axisLine={false}
      tickLine={false}
      interval={xTickInterval}
      minTickGap={denseTimeAxis ? 28 : denseCategories ? 0 : 24}
      height={
        denseTimeAxis
          ? embedded
            ? 36
            : 44
          : denseBarCategories
            ? embedded
              ? 48
              : 76
            : embedded
              ? 36
              : 48
      }
      angle={denseTimeAxis ? -28 : denseBarCategories ? -32 : 0}
      textAnchor={denseCategories ? 'end' : 'middle'}
      padding={{ left: 8, right: 8 }}
      tickFormatter={value => {
        if (timeOnX) {
          return truncateAxisLabel(String(value), denseCategories ? 14 : 18)
        }
        return truncateAxisLabel(value, denseCategories ? 18 : 24)
      }}
    />
  )
  const valueName = (metric?.label || '').trim() || formatBusinessLabel(chart.title || 'Value')
  const locale = metric?.locale || 'en-US'
  const formatValue = (value: unknown) =>
    typeof value === 'number' ? formatBusinessValue('metric_value', value, undefined, metric?.unitFormat ?? undefined, locale) : formatTooltipValue(value, locale)
  const views = chartViews({
    type: chart.type,
    values: rawYValues,
    unitFormat: metric?.unitFormat,
    additive: additiveMeasure,
    overall,
    hasSeries: visibleSeriesNames.length > 0,
    timeOnX,
  })
  // A comparison of an amount that adds up opens as stacked bars: the whole and its parts in one picture.
  const preferred: ChartView = series && additiveMeasure && views.some(option => option.id === 'stacked') ? 'stacked' : 'native'
  const view: ChartView = picked && views.some(option => option.id === picked) ? picked : preferred
  // More than ten bars: horizontal, so every name reads in full on its own line instead of leaning against its neighbours. A very
  // long list shows its first fifteen (the order is the ranking) and says where the rest is.
  const longestLabel = Math.max(0, ...data.map(row => String(row[displayXKey] ?? '').length))
  const horizontal =
    chart.type === 'bar' &&
    !timeOnX &&
    ((!series && categoryCount > 10 && (view === 'native' || view === 'bar')) || (Boolean(series) && view === 'stacked' && (categoryCount > 6 || longestLabel > 14)))
  const HORIZONTAL_MAX = 15
  const horizontalData = horizontal ? data.slice(0, HORIZONTAL_MAX) : data
  const horizontalLabelWidth = Math.min(
    240,
    Math.max(96, Math.max(0, ...horizontalData.map(row => Math.min(36, String(row[displayXKey] ?? '').length))) * 6.3 + 14),
  )
  const pointGap = (value: number) =>
    metric?.unitFormat === 'percent'
      ? `${value > 0 ? '+' : value < 0 ? '-' : ''}${Math.abs(value).toLocaleString(locale, { maximumFractionDigits: 2 })} pts`
      : `${value > 0 ? '+' : value < 0 ? '-' : ''}${formatValue(Math.abs(value))}`
  // Values written on the bars, in the chat up to ten of them and in the panel up to fifteen, where there is room for them.
  const labelled = categoryCount <= (embedded ? 10 : 15)
  const valueLabels = labelled && keys.length === 1
  const direction = metric?.better === 'down' ? 'Lower is better' : metric?.better === 'up' ? 'Higher is better' : ''
  const caption = [metric?.description?.trim(), direction].filter(Boolean).join(' · ')
  const axes = (
    <>
      <CartesianGrid vertical={false} stroke="#E7E8F0" />
      {xAxis}
      <YAxis
        tick={tick}
        axisLine={false}
        tickLine={false}
        width={56}
        tickFormatter={formatAxisNumber}
        domain={yDomain}
      />
      <Tooltip
        formatter={(value: unknown, name: unknown) => [
          name === 'metric_value' || name === valueName ? formatValue(value) : formatTooltipValue(value, locale),
          name === 'metric_value' ? valueName : String(name ?? ''),
        ]}
        labelFormatter={label =>
          timeOnX ? formatTimeAxisLabel(label) ?? String(label) : String(label)
        }
      />
    </>
  )
  // The legend is a list under the chart, so the whole height is for the bars; in the panel there is room for a taller one.
  const chartHeight = denseCategories
    ? embedded
      ? 'h-[16.1rem]'
      : 'h-[30rem]'
    : embedded
      ? 'h-[14.95rem]'
      : 'h-[26rem]'
  const lineLike = view === 'line' || (!horizontal && view !== 'bar' && view !== 'stacked' && (chart.type === 'line' || chart.type === 'area'))
  const legendColor = (key: string, index: number) =>
    lineLike ? COLORS[index % COLORS.length] : key === othersName ? '#CBD5E1' : PIE_COLORS[index % PIE_COLORS.length]
  const legendName = (key: string) => (lineLike ? formatBusinessLabel(key) : key)
  const showLegend = keys.length > 1 && visibleSeriesNames.length > 0 && view !== 'pie' && view !== 'pareto' && view !== 'vs_overall' && chart.type !== 'scatter' && chart.type !== 'pie'
  // One series per line, in the order of the bars, each with its colour: long names stay whole instead of wrapping
  // into each other.
  const legend = showLegend ? (
    <ul className="mt-3 flex flex-col gap-1.5" data-testid="chart-legend" style={{ fontSize: LEGEND_FONT }}>
      {keys.map((key, index) => (
        <li key={key} className="flex items-start gap-2 text-slate-700">
          <span aria-hidden="true" className="mt-[3px] h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: legendColor(key, index) }} />
          <span>{legendName(key)}</span>
        </li>
      ))}
    </ul>
  ) : null
  const body = (
    <>
      {(!hideTitle || views.length > 1) && (
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
          {!hideTitle ? (
            <div className={embedded ? 'answer-chart-title' : 'viz-title'}>{chart.title}</div>
          ) : (
            <span />
          )}
          {views.length > 1 && (
            <div role="group" aria-label="Chart view" className="inline-flex rounded-md border border-slate-200 bg-white p-0.5" data-testid="chart-view-switch">
              {views.map(option => (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={view === option.id}
                  onClick={() => setPicked(option.id)}
                  className={`min-h-7 rounded px-2.5 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-cloudera-orange ${
                    view === option.id ? 'bg-cloudera-navy text-white' : 'text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {caption && (
        <p className="mb-3 text-xs text-slate-600" data-testid="chart-metric-caption">
          {caption}
        </p>
      )}
      {/* No series animation: the chart is whole the moment it appears, so a PDF export never captures it half-drawn. */}
      <div className={horizontal ? '' : chartHeight} style={horizontal ? { height: Math.max(180, horizontalData.length * 26 + 16 + (series ? 28 : 0)) } : undefined} data-testid={horizontal ? 'chart-horizontal' : undefined}>
        <ResponsiveContainer width="100%" height="100%">
    {view === 'pareto' ? (
      <ComposedChart data={paretoRows(labelRows, chart.x!, yField)} margin={chartMargin}>
        <CartesianGrid vertical={false} stroke="#E7E8F0" />
        {xAxis}
        <YAxis yAxisId="value" tick={tick} axisLine={false} tickLine={false} width={56} tickFormatter={formatAxisNumber} />
        <YAxis yAxisId="share" orientation="right" domain={[0, 100]} tick={tick} axisLine={false} tickLine={false} width={44} tickFormatter={value => `${value}%`} />
        <Tooltip
          formatter={(value: unknown, name: unknown) =>
            name === '__cumulative' ? [`${Number(value).toLocaleString(locale, { maximumFractionDigits: 1 })}%`, 'Cumulative share'] : [formatValue(value), valueName]
          }
        />
        <Bar yAxisId="value" dataKey={yField} name={yField} fill={COLORS[0]} radius={[6, 6, 0, 0]} maxBarSize={54} isAnimationActive={false} />
        <Line yAxisId="share" dataKey="__cumulative" name="__cumulative" stroke={COLORS[1]} strokeWidth={2} dot={{ r: 3 }} isAnimationActive={false} />
      </ComposedChart>
    ) : view === 'vs_overall' && typeof overall === 'number' ? (
      <BarChart data={differenceRows(labelRows, chart.x!, yField, overall)} margin={chartMargin}>
        <CartesianGrid vertical={false} stroke="#E7E8F0" />
        {xAxis}
        <YAxis tick={tick} axisLine={false} tickLine={false} width={56} />
        <Tooltip formatter={(value: unknown) => [pointGap(Number(value)), `vs overall ${formatValue(overall)}`]} />
        <ReferenceLine y={0} stroke="#17113F" strokeWidth={1} />
        <Bar dataKey="__difference" name="__difference" radius={[4, 4, 4, 4]} maxBarSize={54} isAnimationActive={false}>
          {differenceRows(labelRows, chart.x!, yField, overall).map((row, index) => (
            <Cell key={index} fill={(row.__difference as number) > 0 ? COLORS[0] : COLORS[1]} />
          ))}
          {labelled && <LabelList dataKey="__difference" position="top" formatter={(value: unknown) => pointGap(Number(value))} style={{ fontSize: GRAPHIC_FONT, fill: '#475569' }} />}
        </Bar>
      </BarChart>
    ) : view === 'pie' ? (
      <PieChart margin={{ bottom: 16 }}>
        <Pie data={data} dataKey={yField} nameKey={chart.x!} innerRadius={52} outerRadius={88} isAnimationActive={false}>
          {data.map((_, index) => <Cell key={index} fill={PIE_COLORS[index % PIE_COLORS.length]} />)}
        </Pie>
        <Tooltip formatter={(value: unknown) => formatValue(value)} />
        <Legend verticalAlign="bottom" wrapperStyle={{ fontSize: LEGEND_FONT, paddingTop: 8 }} />
      </PieChart>
    ) : view === 'line' ? (
      <LineChart data={data} margin={chartMargin}>{axes}{keys.map((key, index) => <Line key={key} dataKey={key} name={key === 'metric_value' ? valueName : formatBusinessLabel(key)} stroke={COLORS[index % COLORS.length]} strokeWidth={2} dot={{ r: 3 }} isAnimationActive={false} />)}</LineChart>
    ) : horizontal ? (
      <BarChart layout="vertical" data={horizontalData} margin={{ top: 4, right: series ? 16 : 64, bottom: series ? 8 : 4, left: 4 }} barCategoryGap={6}>
        <CartesianGrid horizontal={false} stroke="#E7E8F0" />
        {series ? (
          <XAxis type="number" orientation="bottom" tick={tick} axisLine={false} tickLine={false} tickFormatter={formatAxisNumber} />
        ) : (
          <XAxis type="number" hide domain={[0, yCeiling]} />
        )}
        <YAxis
          type="category"
          dataKey={displayXKey}
          width={horizontalLabelWidth}
          tick={tick}
          axisLine={false}
          tickLine={false}
          interval={0}
          tickFormatter={value => truncateAxisLabel(value, 36)}
        />
        <Tooltip
          formatter={(value: unknown, name: unknown) => [formatValue(value), series ? String(name ?? '') : valueName]}
          labelFormatter={label => String(label)}
        />
        {series ? (
          <>
            {keys.map((key, index) => (
              <Bar key={key} dataKey={key} name={key} fill={key === othersName ? '#CBD5E1' : PIE_COLORS[index % PIE_COLORS.length]} stackId="stack" barSize={16} isAnimationActive={false} />
            ))}
          </>
        ) : (
          <Bar dataKey={yField} name={valueName} fill={COLORS[0]} radius={[0, 6, 6, 0]} barSize={14} isAnimationActive={false}>
            <LabelList dataKey={yField} position="right" formatter={(value: unknown) => formatValue(value)} style={{ fontSize: GRAPHIC_FONT, fill: '#475569' }} />
          </Bar>
        )}
      </BarChart>
    ) : view === 'bar' || view === 'stacked' || chart.type === 'bar' ? <BarChart data={data} margin={chartMargin}>{axes}{keys.map((key, index) => (
            <Bar key={key} dataKey={key} name={key === 'metric_value' ? valueName : key} fill={key === othersName ? '#CBD5E1' : (series ? PIE_COLORS : COLORS)[index % (series ? PIE_COLORS : COLORS).length]} radius={view === 'stacked' ? [0, 0, 0, 0] : [6, 6, 0, 0]} maxBarSize={54} stackId={view === 'stacked' ? 'stack' : undefined} isAnimationActive={false}>
              {valueLabels && <LabelList dataKey={key} position="top" formatter={(value: unknown) => formatValue(value)} style={{ fontSize: GRAPHIC_FONT, fill: '#475569' }} />}
            </Bar>
          ))}</BarChart>
      : chart.type === 'area' ? <AreaChart data={data} margin={chartMargin}>{axes}{keys.map((key, index) => <Area key={key} dataKey={key} name={key === 'metric_value' ? valueName : key} stroke={COLORS[index % COLORS.length]} fill={COLORS[index % COLORS.length]} fillOpacity={0.12} isAnimationActive={false} />)}</AreaChart>
      : chart.type === 'scatter' ? <ScatterChart margin={chartMargin}><CartesianGrid vertical={false} stroke="#E7E8F0" /><XAxis type="number" dataKey={chart.x} name={chart.x} tick={tick} /><YAxis type="number" dataKey={chart.y} name={chart.y} tick={tick} width={56} tickFormatter={formatAxisNumber} /><Tooltip cursor={{ strokeDasharray: '3 3' }} formatter={(value: unknown) => formatTooltipValue(value, locale)} />{series ? seriesNames.map((name, index) => <Scatter key={name} name={name} data={rows.filter(row => String(row[series!] ?? 'Unknown') === name)} fill={COLORS[index % COLORS.length]} isAnimationActive={false} />) : <Scatter data={data} fill={COLORS[2]} isAnimationActive={false} />}{series && <Legend wrapperStyle={{ fontSize: LEGEND_FONT }} />}</ScatterChart>
      : chart.type === 'pie' ? <PieChart margin={{ bottom: 16 }}><Pie data={data} dataKey={chart.y} nameKey={chart.x} innerRadius={52} outerRadius={88} isAnimationActive={false}>{data.map((_, index) => <Cell key={index} fill={COLORS[index % COLORS.length]} />)}</Pie><Tooltip formatter={(value: unknown) => formatTooltipValue(value, locale)} /><Legend verticalAlign="bottom" wrapperStyle={{ fontSize: LEGEND_FONT, paddingTop: 8 }} /></PieChart>
      : <LineChart data={data} margin={chartMargin}>{axes}{keys.map((key, index) => (
            <Line
              key={key}
              dataKey={key}
              name={key === 'metric_value' ? valueName : formatBusinessLabel(key)}
              stroke={COLORS[index % COLORS.length]}
              strokeWidth={2}
              dot={{ r: 3 }}
              isAnimationActive={false}
            />
          ))}</LineChart>}
        </ResponsiveContainer>
      </div>
      {legend}
      {horizontal && categoryCount > HORIZONTAL_MAX && (
        <p className="viz-caption mt-1" data-testid="chart-more-note">
          Showing the first {HORIZONTAL_MAX} of {categoryCount}. The Table tab has all of them.
        </p>
      )}
    </>
  )

  if (embedded) {
    return (
      <div className={`${ASSISTANT_CHART_CLASS} ${className}`.trim()} data-pdf-export-chart={exportId}>
        {body}
      </div>
    )
  }

  return (
    <div className={`answer-surface pb-6 ${ASSISTANT_CHART_CLASS} ${className}`.trim()} data-pdf-export-chart={exportId}>
      {body}
    </div>
  )
}

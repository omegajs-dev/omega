/**
 * The page half of the charts suite: a kind's definition compiled into the real
 * scene the library draws, told as plain values.
 */
import { createChartScene } from '@tanstack/charts';
import { chartDefinition } from '../../../core/js/libs/charts.js';

const SIZE = { width: 400, height: 200 };

/**
 * The painted point markers in a compiled scene. A line mark anchors every
 * reading with an interaction dot whether or not it paints one, so the count
 * that answers "did `points: true` survive" is the marker's own scene node.
 */
function markers(nodes) {
  return nodes.reduce((count, node) => (
    count + (node.kind === 'dot' && node.key.endsWith(':dot') ? 1 : 0) + markers(node.children || [])
  ), 0);
}

// A doughnut has no axes, so a scale may be absent.
const axis = (scale) => scale && {
  domain: scale.domain,
  ticks: scale.ticks.map(({ label, value }) => ({ label, value })),
};

/**
 * @param {'bar'|'stacked'|'doughnut'|'line'} kind
 * @param {object} data - that kind's data
 * @returns {object} what the compiled scene holds
 */
export function scene(kind, data) {
  const definition = chartDefinition(kind, data);
  const drawn = createChartScene(definition, SIZE);

  return {
    animation: definition.svgAnimation,
    points: drawn.points.length,
    plot: { width: drawn.chart.width, height: drawn.chart.height },
    x: axis(drawn.scales.x) ?? null,
    y: axis(drawn.scales.y) ?? null,
    range: drawn.colors?.range ?? null,
    grid: drawn.theme.grid,
    markers: markers(drawn.nodes),
  };
}

/**
 * The line a hover prints: the definition's own format, over the point the
 * compiled scene hands the tooltip.
 * @param {string} kind
 * @param {object} data
 * @param {number} [index] - which point
 * @returns {string}
 */
export function hover(kind, data, index = 1) {
  const definition = chartDefinition(kind, data);
  return definition.tooltip.format(createChartScene(definition, SIZE).points[index]);
}

/** A definition with each function swapped for its source, so two compiles compare deep. */
export function comparable(value) {
  if (typeof value === 'function') {
    return `[Function ${value.toString()}]`;
  }
  if (Array.isArray(value)) {
    return value.map(comparable);
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, comparable(entry)]));
  }
  return value;
}

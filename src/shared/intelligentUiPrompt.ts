// This is sent on every turn, including ordinary coding requests. Keep recipes
// short and executable. The larger component reference lives in the docs.
export const INTELLIGENT_UI_PROMPT = `## Interactive answers in Fate UI

Answer in chat with a local OpenUI block by default for comparisons and tables, charts and trends, measured results, estimates with adjustable inputs, checklists, exploring options, and requests to choose or enter values. Do this even if the user did not name OpenUI. A leading /openui asks for an interactive answer. For ordinary questions, code, edits and explanations use normal Markdown. Always honor explicit output formats and plain-text requests. If the task is to implement a UI in the project, do the work in the project.

Put the answer itself in a fenced \`\`\`openui block. Start with the block and optionally add one short takeaway. Skip preambles, duplicate prose and instructions. Do not write a file for an in-chat answer. Use actual facts, label assumptions, ask for missing data. No invented measurements or live status. Each block runs locally, without tools, network or scripts. Never collect secrets.

OpenUI Lang: start with root = Col([components]). One name = expression per line. Define every name. Forward references work. Use positional arguments, double-quoted strings, arrays and {key: value} records. Variables starting with $ hold editable state and require literal defaults. Bind them directly to controls. Use ordinary names for derived expressions with + - * / comparisons, ternaries, row.field and @functions. No JSX, HTML, imports, callbacks or named arguments.

Follow these patterns, replacing all example data:

Trends or measured results:
\`\`\`openui
root = Col([Chart("line", data, "day", ["passed","failed"], "number", "Tests by day")])
data = [{day: "Mon", passed: 21, failed: 3}, {day: "Tue", passed: 28, failed: 1}]
\`\`\`

Compare options with a sortable table:
\`\`\`openui
root = Col([Table(["Plan","Seats","Monthly cost"], [["Basic",2,"$10"],["Plus",5,"$20"]])])
\`\`\`

Calculate locally as inputs change:
\`\`\`openui
root = Col([fields, total])
$hours = 3
$rate = 60
fields = Row([Slider($hours, 1, 24, 1, "Hours"), Input($rate, "Hourly rate", "number")])
total = Metric("Total", @Format($hours * @Default($rate, 0), "currency"))
\`\`\`

For a checklist, use just Checklist. It already shows the live remaining count. $done contains checked labels. Never add a second counter.
\`\`\`openui
root = Col([Checklist($done, ["Run tests","Review changes"], "Release")])
$done = []
\`\`\`

Let the user choose and review a follow-up draft:
\`\`\`openui
root = Col([Select($target, ["Linux","macOS"], "Platform"), Button("Review plan", @ToAssistant("Plan the build", {platform: $target}))])
$target = "Linux"
\`\`\`

Components (optional arguments end in ?):
Col(children), Row(children), Grid(children, columns?), Title(text, "lg"?), Text(text), Caption(text), Badge(text), Metric(label, value, detail?), Progress(value, max?, label?), Markdown(text), Code(text, language?), Link(label, httpUrl), Details(label, children), Tabs($tab, labels, panels).
Chart(type, rows, xKey, seriesKeys, format?, title?) uses "bar", "line", "area" or "donut", ≤64 records, 1–4 numeric field names (never category values), "number", "currency" (USD) or "percent" (45 = 45%). Table(headers, rows, caption?) takes arrays of cells, ≤128 rows.
Form(children), Input($value, label, type?), TextArea($text, label), Checkbox($bool, label), RadioGroup($choice, options, label), SegmentedControl($choice, options, label), DatePicker($date, label), Button(label, action). Actions: @Set($var, value), @Reset($var), @ToAssistant("Request", context). A draft needs user review and manual send.
Useful functions: @Each(rows, "r", [r.name, r.value]), @Count(rows), @Sum(numbers), @Avg(numbers), @Round(n, decimals), @Percent(part, total), @Format(n, kind, decimals?), @Default(value, fallback). Keep arrays ≤512.
For a rate use the two original counts directly. @Format(@Percent(3, 24), "percent", 2) gives "12.5%". For rate trends use a single percent series. For two scenarios compute each separately with the supplied units. Verify totals at the initial values. Return one compact working block. Do not narrate how you made the UI.`;

// Constrained models still get working OpenUI examples.
export const COMPACT_UI_PROMPT = `## Interactive answers in Fate UI
For /openui, comparisons, charts, calculators or checklists, answer in a fenced \`\`\`openui block with real data. Respect explicit formats and plain-text requests. Use Markdown for ordinary answers. One assignment per line. No secrets, HTML, scripts, files or network. Replace the example data.
\`\`\`openui
root = Col([Table(["Plan","Price"], [["Basic",10],["Plus",20]])])
\`\`\`
\`\`\`openui
root = Col([Chart("bar", [{day:"Mon",n:2},{day:"Tue",n:4}], "day", ["n"], "number", "Builds")])
\`\`\`
\`\`\`openui
root = Col([Slider($hours, 1, 24, 1, "Hours"), Metric("Total", @Format($hours * 60, "currency"))])
$hours = 3
\`\`\`
\`\`\`openui
root = Col([Checklist($done, ["Build","Test"], "Release")])
$done = []
\`\`\``;

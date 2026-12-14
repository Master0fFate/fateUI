# Interactive answers in chat

Ask Pi to compare plans, plot test results, estimate a cost or build a checklist. The model can answer with controls that work directly in chat. Change the inputs as often as you like. Calculations, sorting and selections run locally without another model call.

To request the format explicitly, start a message with `/openui`. A project with a Pi command or prompt template of the same name keeps its own command. The model still decides what it returns. Supply real numbers and describe what you want to adjust.

> /openui Estimate monthly spend for 144 GB at $0.35 per GB. Let me change both values.

> Plot build times in seconds across four releases. v1 took 44, v2 took 38, v3 took 28 and v4 took 29.

Move over a trend or focus it and use the arrow keys to inspect a point. The table icon reveals the values. Choose a sortable header to cycle through ascending, descending and original order. Checklists count remaining items. A follow-up button can add a request to the desktop composer. Review the draft and send it yourself.

Fate uses the [OpenUI Lang parser and React runtime by Thesys](https://github.com/thesysdev/openui/tree/fa0fc4132318cb869f4bca0d3193188f71f60fd4). The isolated `@fate-ui/openui` workspace pins `@openuidev/lang-core` and `@openuidev/react-lang` to 1.3.0 with Zod 4.1.13. The app keeps React 18.3.1 and Zod 3.25.76. No separate Thesys account or API key is required.

## Writing an answer

Use ordinary Markdown for explanations and code. To include a local UI in an assistant answer, put each program inside its own `openui` fence. The first line is `root = Col([...])`. Declare one name per line and define every referenced name. Forward references work. Use positional arguments, double-quoted strings, arrays and records. An optional positional slot can be skipped with `null`.

A name starting with `$` holds editable state. Give it a literal default and pass it directly to the control. Use ordinary names for derived expressions with arithmetic, comparisons, ternaries, member access and the functions below. An empty number input produces `null`. Use `@Default` for blanks and guard divisors.

```openui
root = Col([inputs, monthly, checks, reset])
$gb = 144
$rate = 0.35
$done = []
inputs = Row([Slider($gb, 1, 500, 1, "Usage", "GB"), Input($rate, "Cost per GB", "number")])
monthly = Metric("Monthly spend", @Format($gb * @Default($rate, 0), "currency"))
checks = Checklist($done, ["Verify usage", "Confirm rate"], "Review")
reset = Button("Reset", @Reset($gb, $rate, $done))
```

```openui
root = Col([chart, choice, next])
builds = [{release: "v1", time: 44}, {release: "v2", time: 38}, {release: "v3", time: 28}, {release: "v4", time: 29}]
chart = Chart("line", builds, "release", ["time"], "number", "Build time in seconds")
$release = "v4"
choice = Select($release, ["v1", "v2", "v3", "v4"], "Investigate")
next = Button("Review build", @ToAssistant("Review the build", {release: $release}))
```

The [model prompt](../src/shared/intelligentUiPrompt.ts) contains short examples for routine requests. The [renderer tests](../src/renderer/features/chat/InteractiveAnswers.test.tsx) exercise those exact examples with the installed runtime.

## Renderer contract

Lazy-load `src/renderer/features/chat/intelligent-ui/IntelligentAnswer.tsx` for assistant `openui` and `openui-lang` fences. Language matching ignores case and accepts both Markdown fence markers. User messages and other code samples stay inert. Its named export accepts `{ source, isStreaming?, stateKey?, onFollowUp? }`. Supply the raw fenced program, without backticks. Use a stable `stateKey` containing connection/project identity, session identity, message identity and the starting offset of the fence. This key must stay stable as text streams. Distinct conversations and fences must never share keys.

`onFollowUp(text)` receives the short request plus bounded context and field values. When an answer passes the same field name and value in both places, the draft includes it once. Omitting it disables follow-up actions while preserving local interaction. Desktop chat submits an append-only composer request scoped to its connection generation, project and session. The composer rechecks that identity before applying it, preserves all existing text and attachments, clears any saved-session delivery target, and shows a review notice without sending. Session changes and busy composer operations reject the request without changing the draft. Other composer insertion/replacement APIs keep their existing behavior. The renderer never receives a main-process tool executor.

Non-clipped assistant messages in network snapshots also render OpenUI with stable connection/server, workspace generation, session and message keys. They support local interaction. The browser omits the follow-up callback. Snapshot revision is not part of the state key. Clipped messages stay plain text. Omission labels remain visible. Network Markdown disables image loading, local image reads and Mermaid rendering through `allowMedia={false}`. Image alt text and diagram source remain readable.

The root CSS class is `.intelligent-answer`. Styling uses Fate theme and font tokens, supports light/dark palettes, respects compact mode, and adapts corners to skins. Charts use internal numeric geometry only. The model cannot supply SVG markup or style attributes.

## State and recovery

State is retained through navigation/remounts and reloads by `stateKey`. One localStorage envelope, `fate:intelligent-ui:state:v1`, holds an LRU cache of at most 64 blocks, 512,000 serialized state characters in total and 32,000 per block. Values are JSON-normalized, validated and isolated by their supplied keys. Writes happen after user state changes, debounced for 180 ms. Page hide flushes pending changes. Storage failures fall back to in-memory state. The cache is not encrypted and should not be used to collect credentials or secrets. Very old blocks can be evicted. Anonymous blocks without a key do not persist.

Streaming programs show their resolved UI with an updating state, or `Building answer…`. They never expose raw Lang as a loading fallback. Incomplete or invalid final programs show `Interactive answer unavailable`, a short reason and recoverable `View source` details. Runtime rendering is isolated by an error boundary. Valid blocks also retain source access. Missing follow-up capabilities, streaming, and unsupported actions disable the corresponding buttons.

## Safety limits

Programs are untrusted data. Before OpenUI rendering, Fate validates the source and parsed expression graph against the component/function/action allowlist. Bounds include 48,000 source characters, 512 lines, 256 statements, 28 source delimiter levels, bounded expression-graph traversal, 512 list items, 12,000 estimated work per expression and 24,000 across a program. Nested repeated work and circular references are rejected. Range generation, custom-function inputs/outputs, text, list and state nesting are bounded. Replacement and joining preflight their result length before allocation. Addition is normalized to a bounded operation, and state assignments validate live values before the runtime writes them, not just when persisting. Identifiers use Lang's ASCII identifier grammar and are limited to 128 characters. Quoted member names remain quoted through normalization, including vectorized array plucking.

Only genuine normalized `@Set`, `@Reset` and `@ToAssistant` steps can execute. A normalization-only private function marks immutable steps. Incoming source cannot call it. `Action([...])` preserves those step identities and permits at most 16 steps. Reset steps permit at most 16 state targets. Raw action-plan objects are not executable. Actual assignment ASTs are also rechecked for bounded work, pure allowed functions, scoped loop references and the absence of unnormalized addition or executable actions. SDK runtime AST, reactive-assignment and element discriminants are reserved. Source objects, custom-function values and restored state cannot impersonate them. State is bounded before serialization as well as before persistence.

There are no raw HTML, iframe, script, user-supplied SVG, arbitrary CSS, remote media, map or image-search components. `Query`, `Mutation`, `@Run`, `@OpenUrl` and custom action execution are not admitted. No network request or tool action is available to a generated program. Links allow only credential-free HTTP(S) URLs and open solely after an explicit click through the existing Fate browser link flow. Markdown has no raw HTML or images. This does not change project trust or the main/renderer boundary.

OpenUI renderer observability publication is explicitly disabled. Lang Core's installation telemetry script is denied in `pnpm-workspace.yaml`. Upstream's React package may auto-mount its inspector in development builds. Production eliminates that development-only import. Server-side runtime telemetry is opt-in upstream, and browser parser runtimes do not send it.

Upstream attribution and MIT terms are recorded in `THIRD_PARTY_NOTICES.md`. Fate adapts composable local interaction patterns from `thesysdev/open-intelligent-ui` commit `8ecdd17297d1f15cecfbc8750817dda5a576c401`, without its remote services or executable HTML examples.

## Component reference

A question mark marks an optional argument. Use arrays for children. Gap and padding values are in 4 px steps from 0 to 6.

### Layout

```text
Col(children, gap?, align?)
Row(children, gap?, align?, justify?, wrap?)
Grid(children, columns?, minChildWidth?, gap?)
Card(children, variant?, padding?, gap?)
Divider()
Spacer()
```

Alignment accepts `start`, `center`, `end` or `stretch`. Row justification accepts `start`, `center`, `end` or `between`. Rows wrap by default. Grids use two columns by default and at most four. Card variants are `outline` and `soft`.

### Content

```text
Title(text, size?)
Text(textOrNumber, size?, tone?)
Caption(text)
Badge(text, tone?)
Metric(label, valueOrNumber, detail?, tone?)
Callout(title, text?, tone?)
Progress(value, max?, label?)
Code(code, language?)
Markdown(text)
Link(label, url)
```

Sizes are `sm`, `md`, `lg` and `xl`. Tones are `default`, `muted`, `accent`, `success`, `warning` and `danger`. Progress defaults to a maximum of 100. Use Markdown for formatted text and Code for a literal listing.

### Controls

```text
Button(label, action?, variant?, disabled?)
Form(children, action?)
Input(value, label?, type?, placeholder?, disabled?, min?, max?)
TextArea(value, label?, placeholder?, rows?, disabled?)
Select(value, options, label?, placeholder?, disabled?)
Slider(value, min, max, step?, label?, unit?, disabled?)
Checkbox(checked, label, disabled?)
Checklist(done, items, label?)
SegmentedControl(value, options, label?)
RadioGroup(value, options, label?)
DatePicker(value, label?, min?, max?)
Details(label, children, open?)
Tabs(value, labels, panels, label?)
```

- Input types are `text` and `number`. Numeric inputs support native `min` and `max` attributes. Limit entered text to 2,000 characters in an input and 4,000 in a text area. A slider step defaults to 1. Dates use `YYYY-MM-DD`.
- Put the label inside `Input` and declare its initial value separately. For an existing answer of the form `Row([Label("Hours"), Input($h, 3, 1, 24, "Hours")])`, Fate uses the row label and treats the three numbers as the default, minimum and maximum. The default must be in range and match any separate declaration. Only this exact pair accepts `Label`.
- Declare defaults once. For a numeric `Input` or a `Slider`, Fate can ignore a duplicate number in the placeholder or unit position when it ends the argument list and matches the declared default. The slider default must be in range. String placeholders and units keep their normal meaning.
- Select, SegmentedControl and RadioGroup accept strings or records like `{value: "id", label: "Name"}`. Their limits are 128, 8 and 32 options respectively. Tabs accept up to eight labels with matching panels.
- Checklist takes an array of completed labels followed by up to 128 distinct task names. Checkbox takes a boolean.
- Button variants are `ghost` (default), `solid`, `outline` and `soft`. A button needs an explicit action. Use `@Set($name, expression)`, `@Reset($name)`, `@ToAssistant("Request", context)` or `Action([@Set(...), @Reset(...)])`. A form can also run its action on Enter.

### Tables and charts

```text
Table(headers, rows, caption?)
Chart(type, data, x, series, format?, label?)
```

Tables take up to 16 headers and a list of cell arrays. Cells accept values or components. Sorting applies to the full input before displaying up to 128 rows. Only plain string or numeric columns are sortable. A two-column table with a category and a single numeric, dollar or percent series can switch to a bar chart. Returning restores the previous sort order.

Fate also recognizes simple Markdown tables in completed assistant messages, including older chats. The view uses the parsed table cells directly. It never interprets those strings as a program or sends them to a model. Links, code, rich formatting, explicit alignment and oversized tables keep their original Markdown rendering.

Chart types are `line`, `area`, `bar` and `donut`. Use up to 64 records. Pass the category field as `x` and one to four numeric field names as `series`. Donuts need one nonnegative series. Formats are `number`, `currency` (USD) and `percent` (45 means 45%). Switch to the table to see unrounded values, with units in the column headers. Records with missing measurements or ambiguous field mappings fall back to a table.

## Function reference

Keep templates inline in `@Each`. For example, `rows = @Each(items, "r", [r.name, @Format(r.cost, "currency")])` binds `r` only inside the template. Use `""` as the field to sort a list of primitive values.

### Core

```text
@Each(list, "item", inlineTemplate)
@Filter(list, field, operator, value)
@Sort(list, field, direction?)
@Count(list)
@First(list)
@Last(list)
@Sum(numbers)
@Avg(numbers)
@Min(numbers)
@Max(numbers)
@Round(numberOrList, decimals?)
@Floor(numberOrList)
@Ceil(numberOrList)
@Abs(numberOrList)
```

Filter operators are `==`, `!=`, `>`, `<`, `>=`, `<=` and `contains`. Sort directions are `asc` and `desc`.

### Lists

```text
@Append(list, item)
@Prepend(list, item)
@Concat(list, more)
@Remove(list, field, value)
@RemoveAt(list, index)
@Update(list, field, value, setField, setValue)
@Toggle(list, item)
@Includes(listOrText, item)
@Find(list, field, value)
@IndexOf(list, item)
@Take(list, n)
@Slice(listOrText, start, end?)
@Unique(list)
@Reverse(list)
@Range(start, end, step?)
@Pick(list)
@Shuffle(list)
@Flatten(list)
@Chunk(list, size)
```

Range and slice exclude the end. Take accepts negative counts to keep the last items. Flatten removes one level of nesting.

### Numbers

```text
@Pow(base, exponent)
@Sqrt(number)
@Random(min, max, integer?)
@Clamp(number, min, max)
@Percent(part, total)
@Lerp(a, b, t)
@Payment(principal, rate, periods)
```

Percent returns `part / total * 100`, with zero for a zero total. Pass the original counts directly. For example, `@Format(@Percent(3, 24), "percent", 2)` gives `12.5%`. Payment takes the percentage rate per period.

### Text

```text
@Format(value, kind?, decimals?, currency?)
@Join(list, separator?, field?)
@Plural(n, word, plural?)
@Pad(value, length, char?)
@Upper(text)
@Lower(text)
@Trim(text)
@Capitalize(text)
@Split(text, separator?)
@Replace(text, find, replacement)
@Duration(seconds, style?)
@Default(value, fallback)
```

Format kinds are `number`, `currency`, `percent` and `compact`. Currency defaults to USD. Replace matches literal text. Duration accepts `short` and `clock`.

### Dates

```text
@Now()
@Today()
@FormatDate(date, style?)
@AddDays(date, days)
@AddMonths(date, months)
@DaysBetween(from, to)
@MonthsBetween(from, to)
@StartOf(date, unit)
```

Use a calendar date, ISO timestamp or epoch milliseconds. FormatDate supports `date`, `short`, `long`, `weekday`, `month`, `time`, `datetime` and `iso`. StartOf accepts `week`, `month` and `year`. Weeks begin on Monday.

### Data

```text
@GroupBy(rows, key, field?, aggregation?)
@Top(rows, field, n, direction?)
@Between(rows, field, min?, max?)
@Cumulative(rows, field)
@MovingAvg(rows, field, window)
@Change(current, previous)
@Stats(numbers)
```

GroupBy accepts `sum`, `avg`, `count`, `min` and `max`. Between includes both endpoints. Change returns null if the previous value was zero. Stats returns count, minimum, maximum, mean, median and standard deviation.

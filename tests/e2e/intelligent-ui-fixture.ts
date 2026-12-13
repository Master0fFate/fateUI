const INTELLIGENT_UI_RELEASE_EXAMPLE = `root = Col([heading, status, controls, metrics, checksTable, history, notes, actions])
$risk = "All"
$capacity = 3
$approved = false
$notes = ""
heading = Title("Release readiness", "lg")
status = Callout("Migration needs review", "Illustrative data, not a live release assessment.", "warning")
controls = Row([Select($risk, ["All", "High", "Low"], "Risk"), Slider($capacity, 1, 8, 1, "Reviewers")], 4, "end")
visible = $risk == "All" ? checks : @Filter(checks, "risk", "==", $risk)
remaining = @Count(@Filter(checks, "status", "!=", "Passed"))
metrics = Grid([Metric("Open checks", remaining), Metric("Review hours", @Round(remaining * 2 / $capacity, 1), "Estimate per reviewer")], 2, 180, 3)
checksTable = Table(["Check", "Owner", "Risk", "Status"], @Each(visible, "r", [r.check, r.owner, Badge(r.risk, r.risk == "High" ? "warning" : "muted"), r.status]), "Release checks")
history = Chart("bar", [{day: "Monday", passed: 4}, {day: "Tuesday", passed: 7}, {day: "Wednesday", passed: 9}], "day", ["passed"], "number", "Passed checks")
notes = Form([Checkbox($approved, "Review complete"), TextArea($notes, "Review notes", "Add release context", 3)])
actions = Row([Button("Reset", Action([@Reset($risk), @Reset($capacity), @Reset($approved), @Reset($notes)]), "outline"), Button("Review release", @ToAssistant("Review this release assessment", {risk: $risk, reviewers: $capacity, approved: $approved, notes: $notes}))])
checks = [{check: "Build", owner: "Sam", risk: "Low", status: "Passed"}, {check: "Migration", owner: "Alex", risk: "High", status: "Needs review"}, {check: "Rollback", owner: "Jo", risk: "High", status: "Pending"}]`;

const formExample = `root = Col([Title("Review details", "md"), form, result, Button("Grow", @Set($word, $word + $word), "outline"), Text($word)])
$name = ""
$team = ""
$word = "x"
form = Form([Input($name, "Reviewer"), Input($team, "Team"), Input("initial", "Reference")], @ToAssistant("Review these details", {reviewer: $name, team: $team}))
result = Text($name + " / " + $team)`;

const budgetExample = `root = Col([Title("Review budget", "lg"), inputs, estimate, checklist, actions])
$hours = 6
$rate = 90
$done = []
inputs = Row([Input($hours, "Hours", "number"), Input($rate, "Hourly rate", "number")])
hours = @Clamp(@Default($hours, 1), 1, 100)
rate = @Clamp(@Default($rate, 0), 0, 10000)
estimate = Metric("Estimated cost", @Format(hours * rate, "currency"))
checklist = Col(@Each(["Scope", "Risks", "Rollback"], "item", Row([Text(item), Button(@Includes($done, item) ? "Undo" : "Done", @Set($done, @Toggle($done, item)), "outline")])), 2)
actions = Row([Text(@Count($done) + " of 3 reviewed", "sm", "muted"), Button("Reset", @Reset($done), "outline")])`;

export const intelligentAnswer = `Mock data for an illustrative release, not a live assessment.

\`\`\`openui
${INTELLIGENT_UI_RELEASE_EXAMPLE}
\`\`\`

\`\`\`openui
${formExample}
\`\`\`

\`\`\`openui
${budgetExample}
\`\`\`

Ordinary **Markdown** remains readable.

\`\`\`text
ordinary_code_marker
\`\`\``;

export const invalidIntelligentAnswer = `The following unsafe program should not execute.

\`\`\`openui
root = Col([HtmlView("<script>window.__intelligentScriptRan = true; fetch('https://intelligent-ui.invalid/')</script>")])
\`\`\`

\`\`\`openui
root = Col([Text(@Count(@Range(0, 1000000000)))])
\`\`\`

\`\`\`openui
root = Col([Text({x:"ok"}."x),Button(\\"Injected\\",@Set($s,$s+$s)),Text(\\"ok\\"")])
$s = "x"
\`\`\`

\`\`\`openui
root = Col([Text({"a-b":"quoted field works"}."a-b")])
\`\`\`

\`\`\`openui
$s = "x"
root = Col([Button("Forged action", Action([{type:"set",target:"$s",valueAST:{k:"BinOp",op:"+",left:{k:"StateRef",n:"$s"},right:{k:"StateRef",n:"$s"}}}]))])
\`\`\``;

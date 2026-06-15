# Fixture: nondeterministic

Targets `getGreeting` and `generateId` which depend on `Date.now()` and
`Math.random()`. These must be filtered out by the flake filter and never
reported as behavioral diffs.

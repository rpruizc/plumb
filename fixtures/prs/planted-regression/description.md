# Fixture: planted_regression

Changes `computeTotal` to return `0` on empty array instead of throwing.
This is a silent behavioral regression — the function signature is unchanged
but the edge-case behavior differs.

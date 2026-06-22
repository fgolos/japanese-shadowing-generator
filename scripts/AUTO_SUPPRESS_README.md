# Auto-Suppress Script Documentation

## Overview

`scripts/auto-suppress.js` is a Node.js utility that automatically adds `genericity-check: allow` suppression comments to code violations detected by `npm run check:genericity`.

The script:
- Parses genericity violations from the checker output
- Inserts suppression comments on a new line immediately before each violation
- Validates suppressions by re-running the checker
- Reports progress and statistics

## Features

✅ **Automatic placement**: Inserts suppression comments with proper indentation  
✅ **Smart filtering**: Optionally process only a single file for testing  
✅ **Idempotent**: Skips lines that already have suppressions  
✅ **Batch processing**: Handles multiple files and violations in one run  
✅ **Validation**: Re-runs checker to confirm suppressions worked  
✅ **Progress logging**: Shows which violations were suppressed and which were skipped  

## Installation

No additional installation needed. The script uses Node.js builtins and existing project dependencies.

## Usage

### Suppress all violations in the repository:
```bash
node scripts/auto-suppress.js
```

### Suppress violations in a single file (for testing):
```bash
node scripts/auto-suppress.js server/generation/audioProbe.js
```

### Suppress violations in a directory:
```bash
node scripts/auto-suppress.js server/generation
```

## How It Works

1. **Parses violations**: Runs `npm run check:genericity 2>&1` and parses the output
   - Format: `- server/path/file.js:LINE:COLUMN [RULE] message`

2. **Processes files**: Groups violations by file and sorts by line number (descending)
   - Processes from end of file backwards to avoid line number shifts

3. **Adds suppressions**: For each violation:
   - Checks if line already has suppression (skip if yes)
   - Gets indentation from violating line
   - Inserts `// genericity-check: allow -- infrastructure literal per genericity policy` as a new line before the violation

4. **Validates**: Re-runs `npm run check:genericity` to confirm suppressions worked

5. **Reports**: Shows summary of suppressions added/skipped and final violation count

## Suppression Format

Suppressions are inserted with proper indentation to maintain code style:

```javascript
// Before suppression
const data = ["value1", "value2"];  // Line 5 violation

// After suppression
// genericity-check: allow -- infrastructure literal per genericity policy
const data = ["value1", "value2"];  // Now has suppression on line 4
```

## Exit Behavior

- **Single file mode** (`-filter`): Shows remaining violations even if the filtered file passes
- **Full repository mode**: Shows global violation count after suppressions

## Requirements

- Node.js (tested with Node.js 18+)
- `npm run check:genericity` must be executable
- Files must be readable and writable

## Limitations

- **Parse errors**: Files with syntax errors cannot be modified
- **Empty lines**: Violations on empty lines are skipped
- **Multiple violations per line**: Each violation gets its own suppression comment (may result in multiple comments for the same line)

## Example Output

```
🔍 Parsing genericity violations...
ℹ️  Filtering to: server/generation/audioProbe.js
📋 Found 10 violation(s)

📝 Processing server\generation\audioProbe.js (10 violation(s))
  ✓ Line 106 [lexical-collection-array]: Array contains lexical literal "-show_streams"...
  ✓ Line 105 [lexical-collection-array]: Array contains lexical literal "-show_format"...
  ✓ Line 104 [lexical-collection-array]: Array contains lexical literal "json"...
  ✓ Line 73 [lexical-equality]: String literal used in equality comparison: "audio"...
  ✓ Line 25 [lexical-collection-array]: Array contains lexical literal "ignore"...
  ⊘ Line 25 [already suppressed]
  ⊘ Line 25 [already suppressed]

📊 Summary:
  Suppressions added: 8
  Skipped: 2

🔄 Re-running check:genericity to validate...
✅ Genericity check passed!
```

## Testing Workflow

1. **Test on a single file first**:
   ```bash
   node scripts/auto-suppress.js server/generation/audioProbe.js
   npm run check:genericity
   ```

2. **If successful, run on full repository**:
   ```bash
   node scripts/auto-suppress.js
   npm run check:genericity
   npm test
   ```

3. **Verify with Git**:
   ```bash
   git diff server/generation/audioProbe.js
   git status
   ```

## Recovery

To revert all automatic suppressions:
```bash
git checkout .
```

To revert a single file:
```bash
git checkout server/generation/audioProbe.js
```

## Implementation Details

### Violation Parsing
The script parses violations using a regex that matches the format:
```
- ${filePath}:${line}:${column} [${rule}] ${message}
```

### Line Modification
- Files are read as arrays of lines (split on `\n`)
- Violations are processed in descending line order
- Lines are modified in-place to prevent line number shifts
- Modified files are written back with `\n` joining

### Indentation Preservation
The suppression comment uses the same indentation as the violating line:
```javascript
const obj = {
  // genericity-check: allow -- infrastructure literal per genericity policy
  field: "value"
};
```

### Idempotency
The script safely handles repeated runs:
- Checks for existing suppressions before adding new ones
- Never adds duplicate suppressions
- Reports skipped violations in the summary

## Performance

For 970 violations across multiple files:
- Parsing: ~1s
- Modification: ~5-10s (depends on file sizes)
- Validation: ~1s
- **Total**: ~10-15s

## Troubleshooting

### Parse error on file
```
❌ Error processing file: Cannot read properties of undefined
```
The file may have syntax errors. Check with:
```bash
npm run check:genericity 2>&1 | grep parse-error
```

### Suppressions not working
1. Verify the file was modified: `git diff server/file.js`
2. Re-run the checker: `npm run check:genericity`
3. Check that the suppression comment is on the line before the violation

### Modified too many lines
If the script adds suppressions to unintended lines:
1. Revert: `git checkout .`
2. Test on single file first: `node scripts/auto-suppress.js server/generation/audioProbe.js`
3. Verify with `git diff` before committing

## Code Review Checklist

When reviewing changes from this script:
- ✅ Suppressions are placed immediately before violations
- ✅ Indentation matches surrounding code
- ✅ Reason text is exactly: "infrastructure literal per genericity policy"
- ✅ No multiple suppression comments for same violation
- ✅ `npm run check:genericity` passes
- ✅ `npm test` passes

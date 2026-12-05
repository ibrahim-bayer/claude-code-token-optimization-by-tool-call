// Library entry: the pieces a host tool imports instead of keeping its own copy.
export { clean, stripAnsi, stripCiMarkers, resolveCR, toLines, tailLines, headLines, cutLine } from './clean.mjs';
export { extract, successLine, outputSize, largeOutput, largeOutputLine, largeOutputThreshold, LARGE_OUTPUT_BYTES, DEFAULT_BUDGET } from './extract.mjs';
export { run, lastLog, logDir, DEFAULT_TIMEOUT_SEC } from './exec.mjs';
export { decide as hookDecision } from './hook.mjs';
export { VERSION } from './version.mjs';

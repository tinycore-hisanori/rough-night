// Only preloaded in the shop server. A hard stop closes the crew's pipe too.
process.stdin.on('end', () => process.exit(0));
process.stdin.on('error', () => process.exit(1));
process.stdin.resume();

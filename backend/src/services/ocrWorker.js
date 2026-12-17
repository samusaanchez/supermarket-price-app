const { recognize } = require('tesseract.js');

// Executed in an isolated child process. The parent supplies a server-owned path.
async function main() {
  try {
    const { data } = await recognize(process.argv[2], 'spa');
    process.stdout.write(data.text || '');
  } catch {
    // Never print document content or the filename on failure.
    process.exitCode = 1;
  }
}

if (require.main === module) main();

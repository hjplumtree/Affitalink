import { errorDetails } from "../../lib/errorDetails";
// Temporary local test entry: export this page from pages/__storage-check.tsx,
// visit affitalink-storage.localhost:7777/__storage-check, then remove the entry.
import { useEffect, useState } from "react";
import * as workspace from "../../lib/client/browserWorkspace";
import { runBrowserStorageChecks, checkBrowserReload, cleanBrowserTestData } from "./browserStorageChecks";

export default function StorageCheckPage() {
  const [result, setResult] = useState("Storage checks: isolated test data only");
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  async function run(check: (storage: typeof workspace) => Promise<string>) {
    setResult("Running…");
    try { setResult(await check(workspace)); }
    catch (error) { setResult(`FAIL: ${errorDetails(error).message}`); }
  }
  return <main><h1>Browser storage checks</h1>
    <button disabled={!mounted} onClick={() => run(runBrowserStorageChecks)}>Run storage checks</button>{" | "}
    <button disabled={!mounted} onClick={() => run(checkBrowserReload)}>Check after reload</button>{" | "}
    <button disabled={!mounted} onClick={() => run(cleanBrowserTestData)}>Clean test data</button>
    <pre role="status">{result}</pre>
  </main>;
}

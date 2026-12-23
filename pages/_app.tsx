import type { AppProps } from "next/app";
import { useRouter } from "next/router";
import Layouts from "../components/Layouts";
import Navigator from "../components/Navigator";
import PublicShell from "../components/PublicShell";
import Head from "next/head";
import { AuthProvider } from "../components/AuthProvider";
import "../styles/globals.css";

function MyApp({ Component, pageProps }: AppProps) {
  const isLoginPage = useRouter().pathname === "/login";

  return (
    <AuthProvider>
      <Head>
        <title>Affitalink</title>
        <link rel="icon" href="/logo.svg" />
      </Head>
      {isLoginPage ? (
        <PublicShell>
          <Component {...pageProps} />
        </PublicShell>
      ) : (
        <div className="flex">
          <Navigator />
          <Layouts>
            <Component {...pageProps} />
          </Layouts>
        </div>
      )}
    </AuthProvider>
  );
}

export default MyApp;

import type { PropsWithChildren } from "react";

export default function Layouts({ children }: PropsWithChildren) {
  return (
    <main className="ml-[64px] min-h-screen min-w-0 flex-1 px-4 py-5 lg:ml-[232px] lg:px-8 lg:py-7">
      <div className="mx-auto w-full max-w-[1440px]">{children}</div>
    </main>
  );
}

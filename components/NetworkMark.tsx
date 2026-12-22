import Image from "next/image";
import { FlaskConical } from "lucide-react";
import type { Network } from "../lib/networks";

export default function NetworkMark({ network }: { network: Network }) {
  return (
    <span aria-hidden="true" className="grid h-11 w-11 shrink-0 place-items-center rounded-lg border border-border bg-card">
      {network.logo ? <Image src={network.logo} alt="" width={32} height={32} unoptimized className="h-8 w-8 rounded object-contain" />
        : <FlaskConical className="h-5 w-5 text-primary" />}
    </span>
  );
}

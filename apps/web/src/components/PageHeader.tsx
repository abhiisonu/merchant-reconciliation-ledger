import type { ReactNode } from "react";

type Props = { title: string; description: string; children?: ReactNode };

export function PageHeader({ title, description, children }: Props) {
  return (
    <div className="page-header">
      <div>
        <h2 className="page-title">{title}</h2>
        <span className="page-sub">{description}</span>
      </div>
      {children}
    </div>
  );
}

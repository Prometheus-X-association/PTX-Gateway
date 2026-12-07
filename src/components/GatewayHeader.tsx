import { ReactNode } from "react";
import { Sparkles } from "lucide-react";

interface GatewayHeaderProps {
  rightSlot?: ReactNode;
  badgeText?: string;
}

const GatewayHeader = ({ rightSlot, badgeText = "Data Analytics Platform" }: GatewayHeaderProps) => {
  return (
    <header className="text-center mb-4 relative min-h-[120px] py-2 flex flex-col justify-center">
      {rightSlot ? <div className="absolute top-0 right-0">{rightSlot}</div> : null}

      <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-primary/10 border border-primary/20 mb-2 mx-auto">
        <Sparkles className="w-4 h-4 text-primary" />
        <span className="text-[13px] text-primary font-medium">{badgeText}</span>
      </div>
      <h1 className="text-[1.75rem] md:text-[2.2rem] font-bold mb-1 leading-tight">
        Transform Your Data Into{" "}
        <span className="gradient-text">Insights</span>
      </h1>
      <p className="text-sm md:text-[15px] text-muted-foreground max-w-2xl mx-auto leading-snug">
        Upload your data, select your analysis type, and let our platform
        generate actionable insights in minutes
      </p>
    </header>
  );
};

export default GatewayHeader;

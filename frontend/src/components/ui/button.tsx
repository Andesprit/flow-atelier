import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@lib/cn";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-sm text-sm font-medium transition-[background-color,border-color,color,filter] focus-visible:outline-2 focus-visible:outline-primary active:brightness-95 disabled:pointer-events-none disabled:opacity-50",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground hover:brightness-110 disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100",
        outline:
          "border border-border bg-card text-foreground hover:border-border-strong hover:bg-muted",
        ghost: "bg-transparent text-foreground hover:bg-muted",
        destructive:
          "bg-destructive text-primary-foreground hover:brightness-110",
        link: "text-primary underline-offset-4 hover:underline bg-transparent",
      },
      // A finger needs 44px. A mouse does not, and there the controls stay close together.
      size: {
        default: "h-9 px-4 pointer-coarse:h-11 pointer-coarse:px-5",
        sm: "h-8 px-3 text-body pointer-coarse:h-10",
        lg: "h-11 px-6",
        icon: "size-9 pointer-coarse:size-11",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return (
      <Comp
        ref={ref}
        className={cn(buttonVariants({ variant, size, className }))}
        {...props}
      />
    );
  },
);
Button.displayName = "Button";

export { buttonVariants };

import { Toaster as Sonner } from "sonner";

export function Toaster() {
  // Below the bars at the top and clear of the message box at the bottom.
  return (
    <Sonner
      position="top-center"
      offset={{ top: "6.5rem" }}
      mobileOffset={{ top: "calc(env(safe-area-inset-top) + 3.75rem)" }}
      theme="system"
      toastOptions={{
        classNames: {
          toast:
            "!bg-card !border-border !text-foreground !font-sans !text-body !rounded-md !shadow-xl !pr-9 pointer-coarse:!pr-12 group",
          title: "!text-foreground",
          description: "!text-muted-foreground",
          actionButton: "!bg-primary !text-primary-foreground pointer-coarse:!h-10 pointer-coarse:!px-3",
          cancelButton: "!text-muted-foreground",
          closeButton:
            "!absolute !right-1.5 !inset-y-0 !my-auto ![transform:none] !left-auto !border-none !bg-transparent !text-muted-foreground hover:!text-foreground !p-0 !mx-0 !size-6 pointer-coarse:!size-10 [&>svg]:!size-3.5",
        },
      }}
      closeButton
    />
  );
}

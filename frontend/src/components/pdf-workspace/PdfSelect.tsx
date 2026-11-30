import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export const pdfSelectMenuClass = "border-slate-300 bg-white text-slate-950 shadow-lg dark:border-slate-600 dark:bg-slate-900 dark:text-slate-50 [&_[role=option][data-highlighted]]:bg-blue-100 [&_[role=option][data-highlighted]]:text-blue-950 dark:[&_[role=option][data-highlighted]]:bg-blue-800 dark:[&_[role=option][data-highlighted]]:text-white";

interface Props {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  disabled?: boolean;
  id?: string;
  testId?: string;
}

export function PdfSelect({ label, value, options, onChange, disabled, id, testId }: Props) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger id={id} aria-label={label} data-testid={testId}
        className="h-9 min-w-0 border-slate-400 bg-white text-slate-950 focus:ring-blue-500 dark:border-slate-500 dark:bg-slate-900 dark:text-slate-50">
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="start" className={pdfSelectMenuClass}>
        {options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

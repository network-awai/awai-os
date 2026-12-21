import type { ButtonHTMLAttributes, ChangeEvent, CompositionEvent, FormEvent, HTMLAttributes, InputHTMLAttributes, ReactElement, ReactNode } from "react";

export interface BindNativeOptions {
  buttons?: string;
  tonal?: string;
  text?: string;
  skip?: string;
}

export function bindNative(root: HTMLElement, options?: BindNativeOptions): () => void;
export const bind_native: typeof bindNative;

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  label?: ReactNode;
  children?: ReactNode;
  variant?: "primary" | "tonal" | "text";
  busy?: boolean;
  destructive?: boolean;
}
export function Button(props: ButtonProps): ReactElement;

export function Heading(props: { level: 1 | 2 | 3 | 4 | 5 | 6; children?: ReactNode; className?: string }): ReactElement;
export function Card(props: { children?: ReactNode; className?: string }): ReactElement;
export function Stack(props: { children?: ReactNode; className?: string }): ReactElement;
export function Container(props: { children?: ReactNode; className?: string }): ReactElement;

export interface SearchFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "onInput" | "onChange"> {
  id: string;
  label: string;
  value?: string;
  onInput?: (event: FormEvent<HTMLInputElement>) => void;
  onInputChange?: (event: ChangeEvent<HTMLInputElement>) => void;
  onCompositionEnd?: (event: CompositionEvent<HTMLInputElement>) => void;
  onCompositionEndChange?: (event: CompositionEvent<HTMLInputElement>) => void;
  error?: ReactNode;
  iconSrc?: string;
  icon_src?: string;
}
export function SearchField(props: SearchFieldProps): ReactElement;
export const Search_field: typeof SearchField;
export const search_field: typeof SearchField;

export interface FieldProps {
  id: string;
  label: string;
  hint?: ReactNode;
  error?: ReactNode;
  control?: ReactNode | ((attributes: { id: string; "aria-invalid"?: "true"; "aria-describedby"?: string }) => ReactNode);
  children?: ReactNode | ((attributes: { id: string; "aria-invalid"?: "true"; "aria-describedby"?: string }) => ReactNode);
  className?: string;
}
export function Field(props: FieldProps): ReactElement;

export interface NavigationItem { id?: string; label: ReactNode; href: string; iconSrc?: string; icon_src?: string }
export function Navigation(props: { label: string; items: NavigationItem[]; current?: string; className?: string }): ReactElement;
export function Disclosure(props: { label: ReactNode; children?: ReactNode; className?: string }): ReactElement;
export function Status(props: HTMLAttributes<HTMLParagraphElement> & { text?: ReactNode; role?: string; live?: string; atomic?: string }): ReactElement;

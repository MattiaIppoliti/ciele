export interface AuthFormState {
  error: string | null;
  /** A neutral outcome that is not a failure, such as "check your inbox". */
  notice?: string | null;
}

export const EMPTY_AUTH_FORM_STATE: AuthFormState = { error: null };

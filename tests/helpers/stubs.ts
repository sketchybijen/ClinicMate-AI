import { ApiError } from "@/lib/api/errors";

/** A 401 error as thrown by requirePracticeContext, for mocks that simulate a signed-out caller. */
export class UnauthorizedStub extends ApiError {
  constructor() { super(401, "unauthorized", "Authentication required"); }
}

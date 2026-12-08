"""Field locations for calculation errors, independent of the HTTP interface."""


class InputError(ValueError):
    """A calculation error associated with one or more request input paths."""

    def __init__(self, message: str, *paths):
        super().__init__(message)
        self.paths = [list(path) for path in paths]

    def prefixed(self, *prefix):
        return InputError(str(self), *(list(prefix) + path for path in self.paths))

    @property
    def issues(self):
        return [{"path": path, "message": str(self)} for path in self.paths]

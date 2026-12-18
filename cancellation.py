"""Shared cancellation signal for long-running engine tasks."""


class TaskCancelled(Exception):
    """Raised when the user cancels a running download or PDF task."""

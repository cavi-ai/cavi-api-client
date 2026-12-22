from typing import Any, Literal, overload

from .errors import ApiClientError as ApiClientError, BridgeError as BridgeError
from .client import RuntimeClient as RuntimeClient
from .wait import RunWaitResult as RunWaitResult, wait_for_run as wait_for_run
from .native import NativeRuntimeClient as NativeRuntimeClient
from .openclaw import OpenClawClient

@overload
def create_runtime_client(provider_kind: Literal["openclaw"], **options: Any) -> OpenClawClient: ...
@overload
def create_runtime_client(provider_kind: str, **options: Any) -> NativeRuntimeClient: ...

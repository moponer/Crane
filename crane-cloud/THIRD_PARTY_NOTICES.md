# Third-party notices

## DSH Remote Protocol

`packages/remote-protocol` is vendored from
[liguobao/ds-harness-remote](https://github.com/liguobao/ds-harness-remote),
under the MIT License. Its upstream LICENSE is retained in that directory.
Vendored revision: `f5326bbc7d6eefeaf086ce8258f36a2fc4178afe`.

The package provides the Remote Protocol v1 schemas, wire decoding, limits and
control-frame helpers. Crane Cloud implements its own multi-account PostgreSQL
store and coordinator around this package; no hosted DSH Remote server code or
credentials are included.

See also:
- https://github.com/liguobao/ds-harness-remote/blob/main/docs/protocol.md
- https://github.com/liguobao/ds-harness-remote/blob/main/docs/acp-remote.md

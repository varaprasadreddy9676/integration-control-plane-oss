# Backend tests

The Jest config sets `rootDir` to `backend/` and maps `mongodb` to
`<rootDir>/node_modules/mongodb`. Real-MongoDB Jest suites therefore use the
backend's pinned `mongodb@4.17.2` driver rather than installing a second driver
under `backend/test/`. Keep that mapping and the backend pin aligned unless the
real-MongoDB handshake tests have been verified with a new driver major.

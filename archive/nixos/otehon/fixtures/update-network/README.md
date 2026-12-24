Public test-only TLS certificate for the disposable NixOS publisher, subject/SAN
publisher.test. Its private key was removed (see ../README.md). Never use these fixtures as production TLS, release,
owner or recovery credentials. Runtime defaults use system CA certificates and
explicitly enrolled manifest/cache verification roots.

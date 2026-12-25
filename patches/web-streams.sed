# The messages of web-streams-polyfill, as Workers say them.
s/This stream has already been locked for exclusive reading by another reader/This ReadableStream is currently locked to a reader./g
s/This stream has already been locked for exclusive writing by another writer/This WritableStream is currently locked to a writer./g
s/Cannot cancel a stream that already has a reader/This ReadableStream is currently locked to a reader./g
s/Cannot (abort|close) a stream that already has a writer/This WritableStream is currently locked to a writer./g
s/ReadableStream\.prototype\.pipe(To|Through) cannot be used on a locked ReadableStream/This ReadableStream is currently locked to a reader./g
s/ReadableStream\.prototype\.pipe(To|Through) cannot be used on a locked WritableStream/This WritableStream is currently locked to a writer./g
s/`Cannot \$\{e\} a stream using a released reader`/`This ReadableStream reader has been released.`/g
s/`Cannot \$\{e\} a stream using a released writer`/`This WritableStream writer has been released.`/g
s/Cannot close an already-closing stream/Cannot close a writer that is already being closed/g
s/The stream is closing or closed and cannot be written to/This WritableStream has been closed./g
s/the destination writable stream closed before all data could be piped to it/This destination writable stream is closed./g
s/`The stream \(in \$\{[a-z]\} state\) is not in the writable state and cannot be closed`/`This WritableStream has been closed.`/g
s/Reader was released/This ReadableStream reader has been released./g
s/Writer was released/This WritableStream writer has been released./g

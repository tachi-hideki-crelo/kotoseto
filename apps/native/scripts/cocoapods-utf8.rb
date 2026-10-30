# Loaded through RUBYOPT when running CocoaPods (see docs/MOBILE.md).
# CocoaPods returns command output as binary (ASCII-8BIT). When the repository
# path contains non-ASCII characters (e.g. Japanese), React Native's podspecs
# join that output with UTF-8 strings and fail with
# "incompatible character encodings". Tag valid UTF-8 output as UTF-8 instead.
utf8_output = Module.new do
  def execute_command(*args, **kwargs)
    output = super
    return output unless output.is_a?(String)
    # Keep output that is not valid UTF-8 (binary tools) as it was.
    utf8 = output.dup.force_encoding(Encoding::UTF_8)
    utf8.valid_encoding? ? utf8 : output
  end
end

trace = TracePoint.new(:end) do |tp|
  # Compare by name: referencing Pod::Executable here would trigger its
  # autoload inside this hook, and the hook would never see it finish.
  next unless tp.self.is_a?(Module) && tp.self.name == "Pod::Executable"
  tp.self.singleton_class.prepend(utf8_output)
  trace.disable
end
trace.enable

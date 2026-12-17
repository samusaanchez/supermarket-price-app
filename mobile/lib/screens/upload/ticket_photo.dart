import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../providers/auth_provider.dart';
import '../../services/tickets_service.dart';

class TicketPhoto extends StatelessWidget {
  const TicketPhoto({
    super.key,
    required this.ticketId,
    required this.placeholder,
    this.width,
    this.height,
    this.fit,
  });

  final String ticketId;
  final Widget placeholder;
  final double? width;
  final double? height;
  final BoxFit? fit;

  @override
  Widget build(BuildContext context) {
    final owner = context.select((AuthProvider auth) => auth.user?['id']);
    if (owner == null) return placeholder;
    return _TicketPhotoRequest(key: ValueKey((owner, ticketId)), photo: this);
  }
}

class _TicketPhotoRequest extends StatefulWidget {
  const _TicketPhotoRequest({super.key, required this.photo});

  final TicketPhoto photo;

  @override
  State<_TicketPhotoRequest> createState() => _TicketPhotoRequestState();
}

class _TicketPhotoRequestState extends State<_TicketPhotoRequest> {
  late final Future<Uint8List> _bytes;

  @override
  void initState() {
    super.initState();
    _bytes = context.read<TicketsService>().photo(widget.photo.ticketId);
  }

  @override
  Widget build(BuildContext context) {
    final photo = widget.photo;
    return FutureBuilder<Uint8List>(
      future: _bytes,
      builder: (context, snapshot) {
        if (!snapshot.hasData) return photo.placeholder;
        return Image.memory(
          snapshot.data!,
          width: photo.width,
          height: photo.height,
          fit: photo.fit,
          errorBuilder: (_, _, _) => photo.placeholder,
        );
      },
    );
  }
}
